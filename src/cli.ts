#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { picture, text } from "./chart.ts";
import { serve } from "./daemon.ts";
import { type Run, create, going, minute, past, seen } from "./history.ts";
import { type Graph, type Json, alloy, forward, load, query } from "./index.ts";
import { execute, recover } from "./run.ts";
import { check } from "./settings.ts";

const HELP = `graphula run ci.graph                   run it now
  --for 2026-12-20                   what the run is for (today, if you don't say)
  --set test=fail,pass               use these answers instead of running a task, one per round, with no waiting
graphula resume ci.graph                carry on a run that was cut short
graphula again ci.graph fail            run part of a run again: any query, and all that follows
graphula ask ci.graph 'fail - fail@last'
graphula history ci.graph
graphula alloy ci.graph 'merge[running]'   write ci.als, asking whether that can ever be true
graphula serve [folder]                 stay on: start runs from cron and watch, resume cut-short ones, and show them in a browser
  --port 4321
resume, again and ask take the latest run, or the last one --for something.`;

const [command, ...rest] = process.argv.slice(2), flags: Record<string, string[]> = {}, plain: string[] = [];
for (let i = 0; i < rest.length; i++) if (["--for", "--set", "--port"].includes(rest[i])) (flags[rest[i].slice(2)] ||= []).push(rest[++i] ?? ""); else if (rest[i] === "--quiet") flags.quiet = []; else plain.push(rest[i]);
const die = (m: string): never => { console.error(m); process.exit(2); };
const [file = "", ask = ""] = plain;

/** "fail, approve, {"score": 9}" as a list. */
function list(s: string): Json[] {
  let depth = 0, quoted = false; const out = [""];
  for (const c of s) { if (c === '"') quoted = !quoted; if (!quoted && "[{".includes(c)) depth++; if (!quoted && "]}".includes(c)) depth--; if (c === "," && !depth && !quoted) out.push(""); else out[out.length - 1] += c; }
  return out.map(x => { try { return JSON.parse(x) as Json; } catch { return x.trim(); } });
}
function mocks(g: Graph) {
  const out: Record<string, Json[]> = {};
  for (const a of flags.set || []) { const m = /^(\w+)=(.*)$/s.exec(a) || die(`--set needs task=answer, not ${a}`); if (!g.tasks.includes(m[1])) die(`There is no task "${m[1]}"`); out[m[1]] = list(m[2]); }
  return out;
}
const find = (): Run => { const f = flags.for?.[0]; return past(file).filter(r => !f || r.for === f).at(-1) || die(f ? `There's no run for ${f}` : "There are no runs yet"); };

async function carry(g: Graph, run: Run) {
  await execute(g, file, run, { mocks: mocks(g), print: flags.quiet ? undefined : (n, s, note) => console.log(`${n.padEnd(12)} ${s}${note && "  " + note}`) });
  writeFileSync(join(run.dir, "run.mmd"), text(g, run, true));
  try { writeFileSync(join(run.dir, "run.svg"), await picture(g, run, true)); } catch (e) { console.error("No picture: " + (e as Error).message); }
  const stuck = g.tasks.filter(n => run.state[n] === "waiting"), wide = Math.max(...g.tasks.map(n => n.length)) + 2;
  console.log(`\n${run.done === "stuck" ? `Stuck: ${stuck.join(", ")} never started` : run.done === "stopped" ? "Stopped: a limit was broken" : `Finished: ${run.done}`}. Run ${run.n}, for ${run.for}`);
  for (const n of g.tasks) console.log("  " + n.padEnd(wide) + (run.history[n].join(", ") || "waiting"));
  console.log("\n" + run.dir); process.exit(run.done === "pass" ? 0 : 1);
}

if (!command || command === "help" || command === "--help") { console.log(HELP); process.exit(); }
if (command === "serve") serve(file || ".", +(flags.port?.[0] || 4321));
else {
  if (!["run", "resume", "again", "ask", "history", "alloy"].includes(command)) die(`There's no command "${command}"\n\n${HELP}`);
  if (!file) die(`Which graph? For example: graphula ${command} ci.graph`);
  let g!: Graph; try { g = load(readFileSync(file, "utf8")); check(g); } catch (e) { die((e as Error).message); }
  if (command === "run") await carry(g, create(file, g, flags.for?.[0]));
  if (command === "history") for (const r of past(file)) console.log(`${String(r.n).padStart(4)}  ${r.for.padEnd(18)} ${minute(new Date(r.started))}  ${(r.done || (going(r) ? "running" : "cut short")).padEnd(10)} ${g.tasks.filter(n => ["fail", "running"].includes(r.state[n])).map(n => `${n} ${r.state[n]}`).join(", ")}`.trimEnd());
  if (command === "alloy") { const to = file.replace(/\.graph$/, "") + ".als"; try { writeFileSync(to, alloy(g, ask)); } catch (e) { die((e as Error).message); } console.log(`Wrote ${to}`); }
  if (command === "ask") {
    const r = find(), live = seen(file, r); let v: ReturnType<typeof query>;
    try { v = query(g, ask, { ...live, at: k => live.at!(k) || (k === "last" ? undefined : die(`There's no run ${k}`)) }); } catch (e) { die((e as Error).message); }
    if (typeof v! === "boolean") console.log(v); else if (!v!.items.length) console.log("none"); else if (v!.kind === "values") console.log(v!.items.join("\n"));
    else for (const n of v!.items) { const { state, value } = v!.shows![n]; console.log(`${n.padEnd(14)} ${v!.path!.length ? "" : state.padEnd(8)} ${value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value)}`.trimEnd()); }
    process.exit((typeof v! === "boolean" ? v : v!.items.length) ? 0 : 1);
  }
  if (command === "resume" || command === "again") {
    const r = find(); if (going(r)) die("That run is still going");
    for (const n of g.tasks) { r.state[n] ??= "waiting"; r.history[n] ??= []; }
    let picked: string[] = [];
    if (command === "again") {
      try { const v = query(g, ask, seen(file, r)); if (typeof v !== "boolean" && v.kind === "tasks") picked = v.items; } catch (e) { die((e as Error).message); }
      if (!picked.length) die(`"${ask}" doesn't pick any tasks in that run`);
    } else if (r.done) die("That run already finished. To run part of it again, use graphula again");
    for (const n of recover(r)) console.log(`Stopped ${n}, left over from before`);
    for (const n of new Set(picked.flatMap(n => [n, ...forward(g, n)]))) { r.state[n] = "waiting"; delete r.value[n]; delete r.rounds[n]; r.due[n] = 0; r.log.push(`${n} waiting: going again`); }
    await carry(g, r);
  }
}

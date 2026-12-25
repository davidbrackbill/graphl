#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { picture, text } from "./chart.ts";
import { serve } from "./daemon.ts";
import { type Run, create, going, minute, past } from "./history.ts";
import {
  type Graph,
  ends,
  load,
  query,
  read,
  start,
  states,
  summary,
  told,
  tries,
  verdict,
} from "./index.ts";
import { execute, recover } from "./run.ts";

const HELP = `grpl run ci.graph                       run it now
  --for 2026-12-20                      what the run is for (today, if you don't say)
  --set test=1,0                        end a job this way instead of running it, one per try, with no waiting
grpl resume ci.graph                    carry on a run that was cut short or stopped
grpl again ci.graph '!test'             run part of a run again: any question, and all that follows
grpl ask ci.graph '!{test review}'      yes or no, about how a run went. Or a. .a a: :a for the jobs around one
grpl chart ci.graph                     print a run's Mermaid chart: what happened in each job
  --replay                              the run played back instead
grpl history ci.graph
grpl serve [folder]                     stay on: start runs from cron and watch, resume cut-short ones, and show them in a browser
  --port 4321
resume, again, ask and chart take the latest run, or the last one --for something.`;

const [command, ...rest] = process.argv.slice(2),
  flags: Record<string, string[]> = {},
  plain: string[] = [];
for (let i = 0; i < rest.length; i++)
  if (["--for", "--set", "--port"].includes(rest[i]))
    (flags[rest[i].slice(2)] ||= []).push(rest[++i] ?? "");
  else if (["--quiet", "--replay"].includes(rest[i])) flags[rest[i].slice(2)] = [];
  else plain.push(rest[i]);
const die = (m: string): never => {
  console.error(m);
  process.exit(2);
};
const [file = "", ask = ""] = plain;

function mocks(g: Graph) {
  const out: Record<string, ReturnType<typeof read>> = {};
  for (const a of flags.set || []) {
    const m = /^(\w+)=(.*)$/s.exec(a) || die(`--set needs job=how it ends, not ${a}`);
    if (!g.jobs.has(m[1])) die(`There's no job called ${m[1]}`);
    try {
      out[m[1]] = read(m[2]);
    } catch (e) {
      die(`--set ${m[1]}: ${(e as Error).message}`);
    }
  }
  return out;
}
const line = (a: Parameters<typeof told>[0]) => told(a).filter(Boolean).join(": ");
const find = (): Run => {
  const f = flags.for?.[0];
  return (
    past(file)
      .filter((r) => !f || r.for === f)
      .at(-1) || die(f ? `There's no run for ${f}` : "There are no runs yet")
  );
};

async function carry(g: Graph, run: Run) {
  await execute(g, file, run, {
    mocks: mocks(g),
    print: flags.quiet ? undefined : (line) => console.log(line),
  });
  for (const [name, replay] of [
    ["run", false],
    ["replay", true],
  ] as const) {
    writeFileSync(join(run.dir, name + ".mmd"), text(g, run, replay));
    try {
      writeFileSync(join(run.dir, name + ".svg"), await picture(g, run, replay));
    } catch (e) {
      console.error("No picture: " + (e as Error).message);
    }
  }
  const wide = Math.max(...g.tasks.map((n) => n.length)) + 2;
  console.log(`\n${summary(verdict(g, run.progress))}\nRun ${run.n}, for ${run.for}\n`);
  for (const n of g.tasks)
    tries(run.progress, n)
      .map(line)
      .concat(run.progress.last[n] === undefined ? ["never ran"] : [])
      .forEach((t, i) => console.log("  " + (i ? "" : n).padEnd(wide) + t));
  console.log("\n" + join(run.dir, "run.svg"));
  process.exit(run.done === "pass" ? 0 : 1);
}

if (!command || command === "help" || command === "--help") {
  console.log(HELP);
  process.exit();
}
if (command === "serve") serve(file || ".", +(flags.port?.[0] || 4321));
else {
  if (!["run", "resume", "again", "ask", "chart", "history"].includes(command))
    die(`There's no command "${command}"\n\n${HELP}`);
  if (!file) die(`Which graph? For example: grpl ${command} ci.graph`);
  let g!: Graph;
  try {
    g = load(readFileSync(file, "utf8"));
  } catch (e) {
    die((e as Error).message);
  }
  if (!g.tasks.length) die(`${file} has no jobs`);
  if (command === "run") await carry(g, create(file, flags.for?.[0]));
  if (command === "history")
    for (const r of past(file))
      console.log(
        `${String(r.n).padStart(4)}  ${r.for.padEnd(18)} ${minute(new Date(r.started))}  ${(r.done || (going(r) ? "running" : "cut short")).padEnd(10)} ${Object.entries(
          states(g, r.progress),
        )
          .filter(([, s]) => s === "fail" || s === "running")
          .map((x) => x.join(" "))
          .join(", ")}`.trimEnd(),
      );
  if (command === "chart") console.log(text(g, find(), !!flags.replay));
  if (command === "ask") {
    const r = find(),
      e = ends(g, r.progress);
    let v!: ReturnType<typeof query>;
    try {
      v = query(g, ask, e);
    } catch (x) {
      die((x as Error).message);
    }
    if (v.yes !== undefined) console.log(v.yes ? "yes" : "no");
    const wide = Math.max(0, ...v.jobs.map((n) => n.length)) + 2;
    for (const n of v.jobs) {
      const a = tries(r.progress, n).at(-1);
      console.log(`  ${n.padEnd(wide)}${a ? line(a) : "never ran"}`);
    }
    if (v.yes === undefined && !v.jobs.length) console.log("none");
    process.exit((v.yes ?? v.jobs.length) ? 0 : 1);
  }
  if (command === "resume" || command === "again") {
    const r = find(),
      p = r.progress;
    if (going(r)) die("That run is still going");
    let picked: string[] = [];
    if (command === "again") {
      try {
        const v = query(g, ask, ends(g, p));
        picked = g.jobs.has(ask.trim()) ? v.jobs : (v.because ?? v.jobs);
      } catch (e) {
        die((e as Error).message);
      }
      if (!picked.length) die(`${ask} doesn't hold for that run, so there's nothing to run again`);
    } else if (r.done && r.done !== "stopped")
      die("That run already finished. To run part of it again, use grpl again");
    for (const n of recover(r)) console.log(`Stopped ${n}, left over from before`);
    if (picked.length) {
      const first = picked.filter(
        (n, i) =>
          !picked.some(
            (m, k) => m !== n && g.after.get(m)!.has(n) && (!g.after.get(n)!.has(m) || k < i),
          ),
      ); // the rest will follow
      for (const n of new Set(first.flatMap((n) => [n, ...g.after.get(n)!]))) {
        delete p.now[n];
        delete p.last[n];
        delete p.tries[n];
      }
      p.later = [];
      start(g, p, first);
    }
    await carry(g, r);
  }
}

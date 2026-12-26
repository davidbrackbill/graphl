#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { picture, text } from "./chart.ts";
import { serve } from "./daemon.ts";
import { type Run, create, going, historyReader, minute, past } from "./history.ts";
import {
  type Graph,
  codes,
  current,
  forget,
  load,
  query,
  read,
  states,
  summary,
  told,
  tries,
  verdict,
} from "./index.ts";
import { execute, recover } from "./run.ts";

const HELP = `grpl check ci.graph                     validate without starting a run
grpl run ci.graph                       run it now
  --for 2026-12-20                      what the run is for (today, if you don't say)
  --set test=1,0                        end a job this way instead of running it, one code per run, with no waiting
grpl resume ci.graph                    carry on a run that was cut short or stopped
grpl again ci.graph '!'                 run whatever failed again, and all that follows. Or name a job
grpl ask ci.graph '!test'               yes or no: any left side of a line, or a. .a a: :a for the jobs around one
grpl ask ci.graph '{!test@prev test@}' @ means last completed run, @prev the one before it, @3 run 3
grpl chart ci.graph                     print a run's Mermaid chart: what happened in each job
  --replay                              the run played back instead
grpl history ci.graph
grpl serve [folder]                     stay on: start runs from cron and watch, resume cut-short ones, and show them in a browser
  --port 4321
resume, again, ask and chart take the latest run, or the last one --for something.
The exit code is the graph's own; 2 means it never started, and 130 that you stopped it.`;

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
  const out: Record<string, number[]> = {};
  for (const a of flags.set || []) {
    const m = /^(\w+)=(.*)$/s.exec(a) || die(`--set needs job=exit codes, not ${a}`);
    if (!g.jobs.has(m[1])) die(`There's no job called ${m[1]}`);
    if (g.jobs.get(m[1])!.holds) die(`${m[1]} is a named chain. Set the jobs in it`);
    try {
      out[m[1]] = read(m[2]);
    } catch (e) {
      die(`--set ${m[1]}: ${(e as Error).message}`);
    }
  }
  return out;
}
const line = (a: Parameters<typeof told>[0]) => told(a).filter(Boolean).join(": ");
function selected() {
  const f = flags.for?.[0];
  const runs = past(file).filter((r) => f === undefined || r.for === f);
  const run = runs.at(-1) ?? die(f ? "There's no run for " + f : "There are no runs yet");
  return { run, runs };
}

function answers(g: Graph, r: Run) {
  const result = codes(g, r.progress);
  // Handlers see the main result. Questions about a finished run see its final result.
  result[""] = r.done === "pass" || r.done === "fail" ? r.code : undefined;
  return result;
}

async function carry(g: Graph, run: Run) {
  await execute(g, file, run, {
    mocks: run.mocks,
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
      .concat(tries(run.progress, n).length ? [] : ["never ran"])
      .forEach((t, i) => console.log("  " + (i ? "" : n).padEnd(wide) + t));
  console.log("\n" + join(run.dir, "run.svg"));
  process.exit(run.code);
}

if (!command || command === "help" || command === "--help") {
  console.log(HELP);
  process.exit();
}
if (command === "serve") serve(file || ".", +(flags.port?.[0] || 4321));
else {
  if (!["check", "run", "resume", "again", "ask", "chart", "history"].includes(command))
    die(`There's no command "${command}"\n\n${HELP}`);
  if (!file) die(`Which graph? For example: grpl ${command} ci.graph`);
  let g!: Graph, sourceHash!: string;
  try {
    const source = readFileSync(file, "utf8");
    g = load(source);
    sourceHash = new Bun.CryptoHasher("sha256").update(source).digest("hex");
  } catch (e) {
    die((e as Error).message);
  }
  if (command === "check" || command === "run") {
    const plan = mocks(g);
    if (command === "check") {
      console.log(file + " OK (" + g.tasks.length + " jobs)");
      process.exit(0);
    }
    const r = create(file, flags.for?.[0], g.history);
    r.sourceHash = sourceHash;
    r.mocks = plan;
    await carry(g, r);
  }
  if (command === "history")
    for (const r of past(file))
      console.log(
        `${String(r.n).padStart(4)}  ${r.for.padEnd(18)} ${minute(new Date(r.started))}  ${(r.done === "fail" ? `exit ${r.code}` : r.done || (going(r) ? "running" : "cut short")).padEnd(10)} ${Object.entries(
          states(g, r.progress),
        )
          .filter(([, s]) => s === "fail" || s === "running")
          .map((x) => x.join(" "))
          .join(", ")}`.trimEnd(),
      );
  if (command === "chart") console.log(text(g, selected().run, !!flags.replay));
  if (command === "ask") {
    const { run: r, runs } = selected();
    const e = answers(g, r);
    const readHistory = historyReader(runs);
    let v!: ReturnType<typeof query>;
    try {
      v = query(g, ask, e, (ref) => readHistory(ref).code);
    } catch (x) {
      die((x as Error).message);
    }
    if (v.yes !== undefined) console.log(v.yes ? "yes" : "no");
    const wide = Math.max(0, ...v.jobs.map((n) => n.length)) + 2;
    for (const n of v.jobs) {
      if (n.includes("@")) {
        const { run, attempt, code } = readHistory(n);
        const status = !run
          ? "no completed run"
          : n.startsWith("@")
            ? "exit " + code
            : attempt
              ? line(attempt)
              : "never ran";
        console.log("  " + n.padEnd(wide) + (run ? "run " + run.n + "  " : "") + status);
        continue;
      }
      if (!n)
        console.log(
          `  the graph${e[""] === undefined ? " isn't over" : `: ${summary(verdict(g, r.progress))}`}`,
        );
      if (!n) continue;
      const a = current(r.progress, n);
      console.log(`  ${n.padEnd(wide)}${a ? line(a) : "never ran"}`);
    }
    if (v.yes === undefined && !v.jobs.length) console.log("none");
    process.exit((v.yes ?? v.jobs.length) ? 0 : 1);
  }
  if (command === "resume" || command === "again") {
    const r = selected().run,
      p = r.progress;
    if (going(r)) die("That run is still going");
    if (r.sourceHash !== sourceHash)
      die("Graph changed or saved without a source hash. Start a new run");
    r.mocks = { ...r.mocks, ...mocks(g) };
    let picked: string[] = [];
    if (command === "again") {
      try {
        const v = query(g, ask, answers(g, r));
        picked = g.jobs.has(ask.trim()) ? v.jobs : (v.because ?? v.jobs);
        if (picked.includes("")) {
          const failed = Object.entries(states(g, p)).filter(
            ([n, s]) => s === "fail" && !g.jobs.get(n)!.scope,
          );
          const { lost } = verdict(g, p);
          picked = lost.length ? lost : failed.map(([n]) => n);
        }
      } catch (e) {
        die((e as Error).message);
      }
      if (!picked.length) die(`${ask} doesn't hold for that run, so there's nothing to run again`);
    } else if (r.done && r.done !== "stopped")
      die("That run already finished. To run part of it again, use grpl again");
    for (const n of recover(r)) console.log(`Stopped ${n}, left over from before`);
    if (picked.length) forget(g, p, picked);
    await carry(g, r);
  }
}

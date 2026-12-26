// Carries out one run of a graph. step.ts decides; this starts commands, waits, and writes everything down.
import { createWriteStream } from "node:fs";
import { constants } from "node:os";
import { dirname, join, resolve } from "node:path";
import { text } from "./chart.ts";
import { type Process, type Run, alive, born, save, stop, write } from "./history.ts";
import { active, advance, current, finished, verdict } from "./step.ts";
import { seconds } from "./time.ts";
import type { Attempt, Graph } from "./types.ts";

/** A job that runs too long is asked to stop, then made to after this many milliseconds. */
const GRACE = 5000;
/** For a failure, the first line like this says more than the last line printed. */
const TROUBLE = /(?<!\b0 )\b(error|fail|failed|failure|exception|panic)\b/i;

export interface Options {
  /** Exit codes to end jobs with instead of running them, one per run. */
  mocks?: Record<string, number[]>;
  print?: (line: string) => void;
}

/** Stops anything a dead runner left behind. Its unfinished jobs start over, on the same try. */
export function recover(r: Run): string[] {
  const left = Object.entries(r.pids).filter(([, p]) => alive(p));
  for (const [, p] of left) stop(p);
  r.pids = {};
  return left.map(([n]) => n);
}

export async function execute(
  g: Graph,
  file: string,
  run: Run,
  { mocks = {}, print = () => {} }: Options = {},
): Promise<Run> {
  const { dir, progress: p } = run,
    here = dirname(resolve(file)),
    live = new Set<Process>();
  let told = p.frames.length;
  const note = () => {
    save(run);
    write(join(dir, "run.mmd"), text(g, run, false));
    for (; told < p.frames.length; told++) p.frames[told].log.forEach(print);
  };
  run.runner = { pid: process.pid, born: born(process.pid) };
  run.done = "";
  const quit = (s: NodeJS.Signals) => {
    for (const c of live) stop(c, "SIGTERM");
    run.done = "stopped";
    run.ended = Date.now();
    note();
    process.exit(s === "SIGINT" ? 130 : 143);
  };
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);

  /** Runs one attempt and fills in how it ended. */
  async function work(a: Attempt) {
    const n = a.job;
    const job = g.jobs.get(n)!;
    const end = (code: number, said?: string) => {
      return { state: code ? "fail" : "pass", code, said, ended: Date.now() };
    };
    a.began = Date.now();
    await null;
    if (mocks[n]) return end(mocks[n][Math.min(a.n, mocks[n].length) - 1]);
    if (!job.run) throw Error(n + " has no command");
    const path = join(dir, `${n}.${a.n}.log`),
      logs = [createWriteStream(path), createWriteStream(join(dir, n + ".log"))];
    // A job must not produce side effects before recovery knows its process group.
    // If the runner dies before saving, the pipe closes and read fails.
    const gate = 'read -r ready && exec /bin/sh -c "$1" </dev/null';
    const c = Bun.spawn(["/bin/sh", "-c", gate, "grpl", job.run], {
      cwd: here,
      detached: true,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        JOB: n,
        TRY: String(a.try),
        TRIES: String(job.tries),
        CHAIN_TRY: String((job.scope && current(p, job.scope)?.try) || 1),
        RUN_FOR: run.for,
        RUN_DIR: dir,
      },
    });
    const me = { pid: c.pid, born: born(c.pid) };
    let last = "",
      trouble = "",
      late = false,
      force: Timer | undefined;
    live.add(me);
    run.pids[n] = me;
    try {
      save(run);
      c.stdin.write("start\n");
    } finally {
      c.stdin.end();
    }
    const clock =
      job.timeout === undefined
        ? undefined
        : setTimeout(
            () => {
              late = true;
              stop(me, "SIGTERM");
              force = setTimeout(() => stop(me), GRACE);
            },
            seconds(job.timeout) * 1000,
          );
    // The last line printed, or the first that names an error, says what happened.
    const listen = async (s: ReadableStream<Uint8Array>) => {
      const words = new TextDecoder();
      let rest = "";
      const hear = (l: string) => {
        l = l.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim();
        if (l) last = l;
        if (!trouble && TROUBLE.test(l)) trouble = l;
      };
      for await (const x of s) {
        for (const l of logs) l.write(x);
        const ls = (rest + words.decode(x, { stream: true })).split("\n");
        rest = ls.pop()!;
        ls.forEach(hear);
      }
      hear(rest);
    };
    await Promise.all([listen(c.stdout), listen(c.stderr)]);
    await c.exited;
    clearTimeout(clock);
    clearTimeout(force);
    live.delete(me);
    await Promise.all(logs.map((l) => new Promise((done) => l.end(done))));
    if (late) return end(124, `stopped after ${job.timeout}`);
    const code = c.signalCode
      ? 128 + (constants.signals[c.signalCode as NodeJS.Signals] ?? 0)
      : c.exitCode!;
    return end(
      code,
      c.signalCode ? `stopped by ${c.signalCode}` : (code && trouble) || last || undefined,
    );
  }

  // Jobs end in their own time. Each one moves the run on.
  await new Promise<void>((done, fail) => {
    let open = 0;
    const launch = (as: Attempt[]) => {
      for (const a of as) {
        open++;
        if (a.state === "backoff") {
          a.due ??= Date.now() + (mocks[a.job] ? 0 : seconds(a.wait!) * 1000);
          sleep(a, () => {
            open--;
            move([], [a]);
          });
        } else
          work(a)
            .then((outcome) => {
              // Commit the result and decide on retries in the same turn.
              delete run.pids[a.job];
              Object.assign(a, outcome);
              open--;
              move([a], []);
            })
            .catch(fail);
      }
    };
    const move = (ended: Attempt[], rested: Attempt[]) => {
      try {
        launch(advance(g, p, ended, rested));
        note();
        if (!open) done();
      } catch (e) {
        fail(e);
      }
    };
    // Timers can't be longer than about 24 days.
    const sleep = (a: Attempt, then: () => void) => {
      const left = a.due! - Date.now();
      if (left <= 0) then();
      else setTimeout(() => sleep(a, then), Math.min(left, 1e9));
    };
    // Carry on with what a run that was cut short was doing, or start whatever can start.
    const left = active(g, p);
    launch(left.length || finished(g, p) ? left : advance(g, p));
    note();
    if (!open) done();
  });
  process.off("SIGINT", quit);
  process.off("SIGTERM", quit);
  run.code = verdict(g, p).code;
  run.done = run.code ? "fail" : "pass";
  run.ended = Date.now();
  note();
  return run;
}

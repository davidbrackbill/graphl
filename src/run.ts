// Carries out one run of a graph. step.ts decides; this starts commands, waits, and writes everything down.
import { createWriteStream } from "node:fs";
import { constants } from "node:os";
import { dirname, join, resolve } from "node:path";
import { text } from "./chart.ts";
import { type Process, type Run, alive, born, save, stop, write } from "./history.ts";
import { active, advance, start, verdict } from "./step.ts";
import { seconds } from "./time.ts";
import type { Attempt, Graph, Json } from "./types.ts";
import type { read } from "./when.ts";

/** For a failure, the first line like this says more than the last line printed. */
const TROUBLE = /(?<!\b0 )\b(error|fail|failed|failure|exception|panic)\b/i;

export interface Options {
  mocks?: Record<string, ReturnType<typeof read>>;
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
    const n = a.job,
      job = g.jobs.get(n)!,
      end = (code: number, json?: Json, said?: string) => {
        delete run.pids[n];
        Object.assign(a, { state: code ? "fail" : "pass", code, json, said, ended: Date.now() });
        write(join(dir, n + ".json"), JSON.stringify(json ?? null));
      };
    a.began = Date.now();
    await null;
    if (mocks[n]) {
      const m = mocks[n][Math.min(a.try, mocks[n].length) - 1];
      return end(m.code, m.json);
    }
    if (!job.run) return end(0);
    const path = join(dir, `${n}.${a.try}.log`),
      logs = [createWriteStream(path), createWriteStream(join(dir, n + ".log"))];
    const c = Bun.spawn(["/bin/sh", "-c", job.run], {
      cwd: here,
      detached: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        JOB: n,
        TRY: String(a.try),
        TRIES: String(job.tries),
        RUN_FOR: run.for,
        RUN_DIR: dir,
      },
    });
    const me = { pid: c.pid, born: born(c.pid) };
    let last = "",
      trouble = "",
      late = false;
    live.add(me);
    run.pids[n] = me;
    save(run);
    const clock =
      job.timeout === undefined
        ? undefined
        : setTimeout(
            () => {
              late = true;
              stop(me);
            },
            seconds(job.timeout) * 1000,
          );
    // Keep the last full line of each stream: stdout's may be JSON, and either says what happened.
    const listen = async (s: ReadableStream<Uint8Array>) => {
      const words = new TextDecoder();
      let rest = "",
        mine = "";
      const hear = (l: string) => {
        l = l.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim();
        if (l) mine = last = l;
        if (!trouble && TROUBLE.test(l)) trouble = l;
      };
      for await (const x of s) {
        for (const l of logs) l.write(x);
        const ls = (rest + words.decode(x, { stream: true })).split("\n");
        rest = ls.pop()!;
        ls.forEach(hear);
      }
      hear(rest);
      return mine;
    };
    const [out] = await Promise.all([listen(c.stdout), listen(c.stderr)]);
    await c.exited;
    clearTimeout(clock);
    live.delete(me);
    await Promise.all(logs.map((l) => new Promise((done) => l.end(done))));
    if (late) return end(124, undefined, `stopped after ${job.timeout}`);
    const code = c.signalCode
      ? 128 + (constants.signals[c.signalCode as NodeJS.Signals] ?? 0)
      : c.exitCode!;
    let json: Json | undefined;
    try {
      const x = JSON.parse(out) as Json;
      if (x && typeof x === "object" && !Array.isArray(x)) json = x;
    } catch {}
    end(
      code,
      json,
      c.signalCode
        ? `stopped by ${c.signalCode}`
        : json && last === out
          ? undefined
          : (code && trouble) || last || undefined,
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
            if (p.now[a.job] === a.id && a.state === "backoff") move([], [a]);
            else if (!open) done();
          });
        } else
          work(a)
            .then(() => {
              open--;
              move([a], []);
            })
            .catch(fail);
      }
    };
    const move = (ended: Attempt[], rested: Attempt[]) => {
      try {
        const next = advance(g, p, ended, rested);
        launch(next);
        note();
        if (!open) done();
      } catch (e) {
        fail(e);
      }
    };
    // Timers can't be longer than about 24 days, and a cancelled wait shouldn't keep the run open.
    const sleep = (a: Attempt, then: () => void) => {
      const left = a.due! - Date.now();
      if (left <= 0 || p.now[a.job] !== a.id) then();
      else setTimeout(() => sleep(a, then), Math.min(left, 250));
    };
    const left = active(g, p);
    launch(left.length ? left : p.frames.length ? [] : start(g, p));
    note();
    if (!open) done();
  });
  process.off("SIGINT", quit);
  process.off("SIGTERM", quit);
  run.done = verdict(g, p).done;
  run.ended = Date.now();
  note();
  return run;
}

// Carries out one run of a graph. Graph.step decides; this starts commands, waits, and writes everything down.
import { createWriteStream, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { broken } from "./evaluate.ts";
import { type Process, type Run, alive, around, born, save, stop } from "./history.ts";
import { pause, seconds, setting } from "./settings.ts";
import { choices, outcome, step } from "./step.ts";
import type { Graph, Json, Live, RunRef, State } from "./types.ts";

export interface Options { mocks?: Record<string, Json[]>; print?: (task: string, state: string, note: string) => void }

const read = (s: string): Json => { try { return JSON.parse(s) as Json; } catch { return s.trim(); } };
const show = (v?: Json) => v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);

/** Stops anything a dead runner left behind, and puts its unfinished tasks back in line. */
export function recover(r: Run): string[] {
  const left = Object.entries(r.pids).filter(([, p]) => alive(p));
  for (const [, p] of left) stop(p);
  r.pids = {}; for (const n in r.state) if (r.state[n] === "running") r.state[n] = "waiting";
  return left.map(([n]) => n);
}

export async function execute(g: Graph, file: string, run: Run, { mocks = {}, print = () => {} }: Options = {}): Promise<Run> {
  const { state, value, rounds, history, due, dir } = run, here = dirname(resolve(file)), busy = new Map<string, Promise<unknown>>(), live = new Set<Process>(), told = new Map<string, string>();
  run.runner = { pid: process.pid, born: born(process.pid) }; run.done = ""; save(run);

  const set = (n: string, s: State, note = "") => { state[n] = s; run.log.push(`${n} ${s}${note && ": " + note}`); save(run); print(n, s, note); };
  const reset = (n: string) => { if (state[n] !== "waiting") { delete value[n]; state[n] = "waiting"; run.log.push(`${n} waiting: going again`); } };
  const times = (n: string) => history[n].filter(h => h !== "blocked" && h !== "skipped").length;
  // Other runs are read once per decision, so one that ends midway can't be seen two ways.
  const others = new Map<RunRef, Live | undefined>(), view: Live = { state, value, rounds, at: k => { if (!others.has(k)) others.set(k, around(file, run, k)); return others.get(k); } };

  for (const s of ["SIGINT", "SIGTERM"] as const) process.once(s, () => { for (const p of live) stop(p, "SIGTERM"); run.done = "stopped"; run.ended = Date.now(); save(run); process.exit(130); });

  /** Why a task that is about to go round again isn't starting yet. */
  function early(n: string): string {
    const v = setting(g, "backoff", n), k = times(n); if (!k || v === undefined || mocks[n]) return "";
    due[n] ??= Date.now() + pause(v, k) * 1000;
    return Date.now() < due[n] ? `${+pause(v, k).toFixed(2)}s before running again` : "";
  }
  function finish(n: string, v?: Json, failed = false) {
    delete run.pids[n]; delete due[n];
    const end = outcome(g, n, v, failed);
    if (end.value === undefined) delete value[n]; else value[n] = end.value;
    writeFileSync(join(dir, n + ".json"), JSON.stringify(end.value ?? v ?? null));
    history[n].push(end.value !== undefined && typeof end.value !== "object" ? String(end.value) : end.state);
    set(n, end.state, end.why || show(end.value));
  }
  async function start(n: string) {
    const round = times(n) + 1, does = g.does.get(n); told.delete(n);
    set(n, "running", round > 1 ? `round ${round}` : ""); await null;
    if (mocks[n]) return finish(n, mocks[n][Math.min(round, mocks[n].length) - 1]);
    if (does?.run === undefined) return finish(n, does?.is);
    const log = createWriteStream(join(dir, n + ".log")), limit = setting(g, "timeout", n);
    const p = Bun.spawn(["/bin/sh", "-c", does.run], { cwd: here, detached: true, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { ...process.env, TASK: n, ROUND: String(round), RUN_FOR: run.for, RUN_DIR: dir, CHOICES: choices(g, n).join(" ") } });
    const me = { pid: p.pid, born: born(p.pid) }; let out = "", late = false; live.add(me); run.pids[n] = me; save(run);
    const clock = limit === undefined ? undefined : setTimeout(() => { late = true; stop(me); }, seconds(limit) * 1000);
    const words = new TextDecoder();
    await Promise.all([(async () => { for await (const c of p.stdout) { out += words.decode(c, { stream: true }); log.write(c); } })(), (async () => { for await (const c of p.stderr) log.write(c); })()]);
    const code = await p.exited; clearTimeout(clock); live.delete(me); log.end();
    const said = read(out.trimEnd().split("\n").at(-1) ?? "");
    if (late) finish(n, { reason: "timeout" }, true);
    else if (code === 0) finish(n, said);
    else finish(n, said && typeof said === "object" ? said : { reason: p.signalCode ? "killed" : "exit", ...(p.signalCode ? {} : { code }), ...(said === "" ? {} : { said }) }, true);
  }

  let broke;
  for (;;) {
    others.clear();
    if ((broke = broken(g, view)[0])) break;
    const next = step(g, view); let held = false;
    for (const s of ["skipped", "blocked"] as const) for (const n of next[s]) { history[n].push(s); set(n, s); }
    if (next.skipped.length || next.blocked.length) continue;
    if (next.again.length) { const { to, tasks } = next.again[0]; rounds[to] = (rounds[to] || 1) + 1; tasks.forEach(reset); save(run); continue; }
    const wait = (n: string, why: string) => { held = true; if (told.get(n) !== why) { told.set(n, why); print(n, "waiting", why); save(run); } };
    for (const n of next.waits) wait(n, "for another run to end");
    for (const n of next.start) { const why = early(n); if (why) wait(n, why); else busy.set(n, start(n).then(() => busy.delete(n))); }
    if (!busy.size && !held) break;
    await Promise.race([...busy.values(), ...(held ? [Bun.sleep(250)] : [])]);
  }
  if (broke) for (const p of live) stop(p, "SIGTERM");
  const any = (...s: State[]) => g.tasks.some(n => s.includes(state[n]));
  run.done = broke ? "stopped" : any("waiting") ? "stuck" : any("fail", "blocked") ? "fail" : "pass"; run.ended = Date.now(); save(run);
  return run;
}

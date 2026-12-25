// Every run is a folder: runs/<graph>/<when>/, with its state, answers, logs and chart.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { Graph, Json, Live, RunRef, State } from "./types.ts";

export interface Process { pid: number; born: string }
export type Ending = "" | "pass" | "fail" | "stuck" | "stopped";
export interface Run {
  dir: string; n: number; for: string; started: number; ended?: number; done: Ending;
  state: Record<string, State>; value: Record<string, Json>; rounds: Record<string, number>;
  history: Record<string, string[]>; due: Record<string, number>; pids: Record<string, Process>;
  log: string[]; runner?: Process; resumed?: number;
}

const two = (x: number) => String(x).padStart(2, "0");
export const day = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
export const minute = (d: Date) => `${day(d)} ${two(d.getHours())}:${two(d.getMinutes())}`;

/** When a process began, so a new process that got an old number isn't mistaken for it. */
export function born(pid: number): string {
  const p = Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], { stderr: "ignore" });
  return p.success ? p.stdout.toString().trim() : "";
}
export const alive = (p?: Process) => !!p?.born && born(p.pid) === p.born;
export const stop = (p: Process, signal: NodeJS.Signals = "SIGKILL") => { try { process.kill(-p.pid, signal); } catch {} };

export const folder = (file: string) => join(dirname(resolve(file)), "runs", basename(file, ".graph"));
export const going = (r: Run) => !r.done && alive(r.runner);
export const save = (r: Run) => { const f = join(r.dir, "state.json"); writeFileSync(f + ".tmp", JSON.stringify(r, null, 1)); renameSync(f + ".tmp", f); };
export function past(file: string): Run[] {
  const home = folder(file);
  if (!existsSync(home)) return [];
  return readdirSync(home).flatMap(d => { try { return [JSON.parse(readFileSync(join(home, d, "state.json"), "utf8")) as Run]; } catch { return []; } }).sort((a, b) => a.n - b.n);
}
export function create(file: string, g: Graph, what = day(new Date())): Run {
  const dir = join(folder(file), new Date().toISOString().replace(/[:.]/g, "-") + "-" + process.pid), all = <T>(x: () => T) => Object.fromEntries(g.tasks.map(n => [n, x()])) as Record<string, T>;
  mkdirSync(dir, { recursive: true });
  return { dir, n: (past(file).at(-1)?.n || 0) + 1, for: what, started: Date.now(), done: "", state: all((): State => "waiting"), value: {}, rounds: {}, history: all((): string[] => []), due: {}, pids: {}, log: [] };
}

/** A run as a question sees it. Tasks a dead run never finished count as blocked. */
export function seen(file: string, r: Run): Live {
  const on = going(r), state = on ? r.state : Object.fromEntries(Object.entries(r.state).map(([n, s]) => [n, s === "running" || s === "waiting" ? "blocked" : s])) as Record<string, State>;
  return { state, value: r.value, rounds: r.rounds, going: on, at: ref => around(file, r, ref) };
}
/** "last" is the run before this one, a number is that run, and anything else is what a run was for. */
export function around(file: string, r: Run, ref: RunRef): Live | undefined {
  const found = past(file).filter(x => ref === "last" ? x.n < r.n : typeof ref === "number" ? x.n === ref : x.for === ref && x.n !== r.n).at(-1);
  return found && seen(file, found);
}

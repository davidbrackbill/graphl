// Every run is a folder: runs/<graph>/<when>/, with its state, answers, logs and charts.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fresh } from "./step.ts";
import type { Progress } from "./types.ts";

export interface Process {
  pid: number;
  born: string;
}
export type Ending = "" | "pass" | "fail" | "stopped";
export interface Run {
  dir: string;
  n: number;
  for: string;
  started: number;
  ended?: number;
  done: Ending;
  /** The exit code it ended with. */
  code?: number;
  progress: Progress;
  pids: Record<string, Process>;
  runner?: Process;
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
export const stop = (p: Process, signal: NodeJS.Signals = "SIGKILL") => {
  try {
    process.kill(-p.pid, signal);
  } catch {}
};

export const folder = (file: string) =>
  join(dirname(resolve(file)), "runs", basename(file, ".graph"));
export const going = (r: Run) => !r.done && alive(r.runner);
export function write(path: string, what: string) {
  writeFileSync(path + ".tmp", what);
  renameSync(path + ".tmp", path);
}
export const save = (r: Run) => write(join(r.dir, "state.json"), JSON.stringify(r, null, 1));

/** Every run there has been, including ones written by older versions, which can't be shown. */
export function every(file: string): Run[] {
  const home = folder(file);
  if (!existsSync(home)) return [];
  return readdirSync(home)
    .flatMap((d) => {
      try {
        return [JSON.parse(readFileSync(join(home, d, "state.json"), "utf8")) as Run];
      } catch {
        return [];
      }
    })
    .sort((a, b) => a.n - b.n);
}
export const past = (file: string) => every(file).filter((r) => r.progress?.reached);
export function create(file: string, what = day(new Date())): Run {
  const dir = join(
    folder(file),
    new Date().toISOString().replace(/[:.]/g, "-") + "-" + process.pid,
  );
  mkdirSync(dir, { recursive: true });
  return {
    dir,
    n: (every(file).at(-1)?.n || 0) + 1,
    for: what,
    started: Date.now(),
    done: "",
    progress: fresh(),
    pids: {},
  };
}

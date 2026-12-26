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
import { current, fresh } from "./step.ts";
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
  sourceHash?: string;
  mocks?: Record<string, number[]>;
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
/** An unreaped runner still has a start time but cannot advance a run. */
export function going(r: Run): boolean {
  if (r.done || !r.runner?.born) return false;
  const p = Bun.spawnSync(["ps", "-o", "stat=", "-o", "lstart=", "-p", String(r.runner.pid)], {
    stderr: "ignore",
  });
  const row = p.stdout.toString().trim();
  return p.success && !row.startsWith("Z") && row.replace(/^\S+\s+/, "") === r.runner.born;
}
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
/** @last and @prev skip unfinished and stopped runs. @N is an absolute run number. */
export function historyReader(runs: Run[]) {
  const done = runs.filter((r) => r.progress?.reached && (r.done === "pass" || r.done === "fail"));
  return (ref: string) => {
    const [name, which] = ref.split("@");
    const run =
      which === "last"
        ? done.at(-1)
        : which === "prev"
          ? done.at(-2)
          : done.find((r) => r.n === Number(which));
    const attempt = run && name ? current(run.progress, name) : undefined;
    return { run, attempt, code: name ? attempt?.code : run?.code };
  };
}

export function create(file: string, what = day(new Date()), references: string[] = []): Run {
  const runs = every(file);
  const read = historyReader(runs);
  const progress = fresh();
  if (references.length)
    progress.history = Object.fromEntries(references.map((ref) => [ref, read(ref).code]));
  const dir = join(
    folder(file),
    new Date().toISOString().replace(/[:.]/g, "-") + "-" + process.pid,
  );
  mkdirSync(dir, { recursive: true });
  return {
    dir,
    n: (runs.at(-1)?.n || 0) + 1,
    for: what,
    started: Date.now(),
    done: "",
    progress,
    pids: {},
  };
}

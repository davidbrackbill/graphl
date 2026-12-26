// Decides what happens next. Runs nothing itself: the runner and the playground both tell it what ended,
// and it says what to start.
//
// - A job starts once, when a line into it holds, or straight away if no line leads to it.
// - A job that fails is tried again by itself, up to its tries. Only the last failure is seen by anyone else.
// - A named chain is a job made of jobs. It's over when nothing in it is left to do, and trying it again
//   starts it from the top.
// - Lines about the whole graph hold once everything else is over.
//
// A graph, or a chain, ends with the first of these: a number other than 0 that a line reached, the code of the
// first unhandled failure, or 0. A fired [code] catches that result. A number covers its entire path.
import { pause } from "./time.ts";
import type { Attempt, Frame, Graph, Progress, State } from "./types.ts";
import { type Codes, holds } from "./when.ts";

export const fresh = (): Progress => ({ attempts: [], now: {}, reached: [], frames: [] });
const over = (a?: Attempt) => a?.state === "pass" || a?.state === "fail";
export const current = (p: Progress, n: string): Attempt | undefined => p.attempts[p.now[n]];

/** What's running or waiting to be tried again, not counting a chain whose jobs are running. */
export const active = (g: Graph, p: Progress) =>
  g.tasks.flatMap((n) => {
    const a = current(p, n);
    return a && !over(a) && !(g.jobs.get(n)!.holds && a.state === "running") ? [a] : [];
  });
export const states = (g: Graph, p: Progress) =>
  Object.fromEntries(g.tasks.map((n) => [n, current(p, n)?.state ?? "waiting"])) as Record<
    string,
    State
  >;
export const codes = (g: Graph, p: Progress): Codes => ({
  ...p.history,
  ...Object.fromEntries(
    g.tasks.flatMap((n) => (over(current(p, n)) ? [[n, current(p, n)!.code]] : [])),
  ),
  "": p.over?.code,
});
/** Whether there's nothing left to do. */
export const finished = (g: Graph, p: Progress) => !!p.over && !active(g, p).length;

/** 40ms, 2.4s, 12s, 3m 5s */
export function took(a: Attempt): string {
  if (a.began === undefined || a.ended === undefined) return "";
  const s = (a.ended - a.began) / 1000;
  if (s < 1) return Math.round(s * 1000) + "ms";
  if (s < 60) return (s < 10 ? +s.toFixed(1) : Math.round(s)) + "s";
  if (s < 3600) return `${Math.floor(s / 60)}m ${Math.floor(s % 60)}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** The code a set of attempts comes to, and the failures still unhandled. */
function result(attempts: Attempt[], reached: Progress["reached"], later: Attempt[] = []) {
  const covered = new Set(reached.flatMap((r) => r.from));
  // A join with a final handler can still catch a job from the main phase.
  for (const a of attempts.concat(later)) for (const id of a.catches ?? []) covered.add(id);
  const lost = attempts
    .filter((a) => a.state === "fail" && !covered.has(a.id))
    .sort((a, b) => a.order! - b.order!);
  return { code: reached.find((r) => r.end)?.end ?? lost[0]?.code ?? 0, lost };
}

/**
 * Moves a run on. `ended` are attempts that just passed or failed, `rested` are ones whose wait is over.
 * Returns the attempts to start now: "running" ones at once, "backoff" ones after their wait.
 * With neither, it starts whatever can start, which is how a run begins.
 */
export function advance(
  g: Graph,
  p: Progress,
  ended: Attempt[] = [],
  rested: Attempt[] = [],
): Attempt[] {
  const f: Frame = { log: [], set: {}, fired: [] };
  const out: Attempt[] = [];
  const job = (n: string) => g.jobs.get(n)!;
  const tell = (a: Attempt, text = "") =>
    (f.set[a.job] = { state: a.state, ...(text && { text }) });
  const inside = (n: string) =>
    job(n)
      .holds?.map((m) => current(p, m))
      .filter((a) => a) as Attempt[];

  function begin(n: string, from: number[], k = 1, catches?: number[]) {
    const { tries, backoff, holds } = job(n);
    const wait = pause(backoff, k);
    const count = p.attempts.filter((a) => a.job === n).length + 1;
    const a: Attempt = {
      id: p.attempts.length,
      job: n,
      try: k,
      n: count,
      state: wait ? "backoff" : "running",
      from,
    };
    if (catches?.length) a.catches = catches;
    if (wait) a.wait = wait;
    p.attempts.push(a);
    p.now[n] = a.id;
    out.push(a);
    tell(a, wait || (k > 1 ? `try ${k}` : ""));
    f.log.push(
      wait
        ? `${n} waits ${wait} before try ${k} of ${tries}`
        : `${n} running${k > 1 ? `, try ${k} of ${tries}` : ""}`,
    );
    if (holds) {
      for (const m of holds) delete p.now[m];
      p.reached = p.reached.filter((r) => r.scope !== n);
    }
  }
  function end(a: Attempt) {
    a.order = p.attempts.filter((x) => x.order !== undefined).length;
    const how = [a.code ? `exit ${a.code}` : "", took(a)].filter(Boolean).join(", ");
    tell(a, how);
    f.log.push(`${a.job} ${a.state}${how && ": " + how}`);
    const { tries, retry } = job(a.job);
    if (a.state === "fail" && a.try < tries && (!retry || retry.includes(a.code!)))
      begin(a.job, a.from, a.try + 1, a.catches);
  }

  ended.forEach(end);
  for (const a of rested) {
    a.state = "running";
    tell(a, `try ${a.try}`);
    f.log.push(`${a.job} running, try ${a.try} of ${job(a.job).tries}`);
    out.push(a);
  }
  for (let more = true; more;) {
    more = false;
    const open = (scope: string) => !scope || current(p, scope)?.state === "running";
    // What nothing leads to starts by itself.
    for (const n of g.tasks)
      if (open(job(n).scope) && p.now[n] === undefined && !g.lines.some((l) => l.to === n)) {
        begin(n, []);
        more = true;
      }
    const now = codes(g, p);
    g.lines.forEach((l, line) => {
      if (
        !open(l.scope) ||
        (l.to ? p.now[l.to] !== undefined : p.reached.some((r) => r.line === line))
      )
        return;
      const why = holds(l.when, now);
      if (!why) return;
      const led = why.flatMap((n) => (n && !n.includes("@") ? [current(p, n)!] : []));
      const from = [...new Set(led.flatMap((a) => [a.id, ...a.from]))];
      for (const n of why) f.fired.push([n, l.to ?? String(l.end)]);
      if (l.to) {
        // Only terms that actually fired can catch. Keep the original codes for other edges.
        const catches: number[] = [];
        for (const t of l.when.terms) {
          if (t.not || !now[t.job] || !why.includes(t.job) || t.job.includes("@")) continue;
          if (t.job) catches.push(current(p, t.job)!.id);
          else p.over!.caught = true;
        }
        begin(l.to, from, 1, catches);
      } else p.reached.push({ line, end: l.end!, scope: l.scope, from });
      more = true;
    });
    if (more) continue;
    // A chain is over when nothing in it is left to do.
    for (const n of g.tasks) {
      const a = current(p, n);
      if (!job(n).holds || a?.state !== "running" || !inside(n).every(over)) continue;
      a.code = result(
        inside(n),
        p.reached.filter((r) => r.scope === n),
      ).code;
      a.state = a.code ? "fail" : "pass";
      const mine = p.attempts.filter((x) => x.id > a.id && job(x.job).scope === n && x.ended);
      if (mine.length) {
        a.began = Math.min(...mine.map((x) => x.began!));
        a.ended = Math.max(...mine.map((x) => x.ended!));
      }
      end(a);
      more = true;
    }
    if (!more && !p.over && !active(g, p).length) {
      p.over = { code: main(g, p).code, attempts: p.attempts.length, reached: p.reached.length };
      more = true;
    }
  }
  p.frames.push(f);
  // Chains start their own jobs, so there's nothing to do for them but wait.
  return out.filter(
    (a) => p.now[a.job] === a.id && !over(a) && (a.state === "backoff" || !job(a.job).holds),
  );
}

const top = (g: Graph, p: Progress, from = 0, to = Infinity) =>
  p.attempts.filter(
    (a) => a.id >= from && a.id < to && p.now[a.job] === a.id && !g.jobs.get(a.job)?.scope,
  );
const main = (g: Graph, p: Progress, later?: Attempt[]) =>
  result(
    top(g, p, 0, p.over?.attempts),
    p.reached.slice(0, p.over?.reached).filter((r) => !r.scope),
    later,
  );

/** How a finished run went: its code, the failures behind it, and the number that set it, if one did. */
export function verdict(g: Graph, p: Progress) {
  const handlers = p.over ? top(g, p, p.over.attempts) : [];
  const first = main(g, p, handlers);
  const late = p.over ? p.reached.slice(p.over.reached).filter((r) => !r.scope) : [];
  const second = result(handlers, late);
  const useMain = first.code && !p.over?.caught && !late.length;
  const { code, lost } = useMain ? first : second;
  const set = (useMain ? p.reached : late).find((r) => !r.scope && r.end === code && r.end);
  const never = g.tasks.filter((n) => !p.attempts.some((a) => a.job === n));
  return { code, lost: lost.map((a) => a.job), set: set && g.lines[set.line], never };
}

const list = (xs: string[]) =>
  xs.length < 4 ? xs.join(", ") : xs.slice(0, 3).join(", ") + ` and ${xs.length - 3} more`;
export function summary(v: ReturnType<typeof verdict>): string {
  const why = v.set
    ? `, set by ${v.set.when.terms.map((t) => t.job || "the graph").join(" ")} >> ${v.code}`
    : v.lost.length
      ? `: ${list(v.lost)} failed`
      : "";
  return `Ended with ${v.code}${why}${v.never.length ? `. Never ran: ${list(v.never)}` : ""}`;
}

/** Forgets some jobs and everything that followed them, so the next advance runs them again. */
export function forget(g: Graph, p: Progress, jobs: string[]) {
  const tops = jobs.map((n) => g.jobs.get(n)!.scope || n);
  const late = top(g, p, p.over?.attempts ?? Infinity).map((a) => a.job);
  const gone = new Set([...tops, ...late].flatMap((n) => [n, ...g.after.get(n)!]));
  for (const n of [...gone]) for (const m of g.jobs.get(n)!.holds ?? []) gone.add(m);
  const ids = new Set([...gone].map((n) => p.now[n]));
  for (const n of gone) delete p.now[n];
  p.reached = p.reached.slice(0, p.over?.reached).filter((r) => !r.from.some((id) => ids.has(id)));
  delete p.over;
}

// Decides what happens next. Runs nothing itself: the runner and the playground both tell it what ended,
// and it says what to start.
//
// When a line starts a job:
// - it hasn't run: it runs
// - the line came round a loop from the job's own last run: it runs again, and the rest of the loop is cleared.
//   Anything in the loop that is still running gets to finish first
// - otherwise nothing happens. Two lines into one job don't run it twice
// - it has a backoff: it waits before each new try
// - its tries are used up: it fails, logged as exhausted, and stays that way
import { together } from "./load.ts";
import { pause } from "./time.ts";
import type { Attempt, Ends, Frame, Graph, Progress, State } from "./types.ts";
import { holds } from "./when.ts";

export const fresh = (): Progress => ({
  attempts: [],
  now: {},
  last: {},
  tries: {},
  later: [],
  frames: [],
});
const over = (a?: Attempt) => a?.state === "pass" || a?.state === "fail";
export const current = (p: Progress, n: string): Attempt | undefined => p.attempts[p.now[n]];
export const active = (g: Graph, p: Progress) =>
  g.tasks.flatMap((n) => {
    const a = current(p, n);
    return a && !over(a) ? [a] : [];
  });
export const states = (g: Graph, p: Progress) =>
  Object.fromEntries(g.tasks.map((n) => [n, current(p, n)?.state ?? "waiting"])) as Record<
    string,
    State
  >;
export const ends = (g: Graph, p: Progress): Ends =>
  Object.fromEntries(g.tasks.map((n) => [n, current(p, n)]));

/** 40ms, 2.4s, 12s, 3m 5s */
export const took = (a: Attempt) => {
  const s = ((a.ended ?? 0) - (a.began ?? 0)) / 1000;
  return a.began === undefined || a.ended === undefined
    ? ""
    : s < 1
      ? Math.round(s * 1000) + "ms"
      : s < 10
        ? +s.toFixed(1) + "s"
        : s < 60
          ? Math.round(s) + "s"
          : s < 3600
            ? `${Math.floor(s / 60)}m ${Math.floor(s % 60)}s`
            : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};

function begin(p: Progress, job: string, causes: Attempt[]): Attempt {
  const a: Attempt = {
    id: p.attempts.length,
    job,
    try: 0,
    state: "running",
    from: [...new Set(causes.flatMap((c) => [c.id, ...c.from]))],
  };
  p.attempts.push(a);
  p.now[job] = p.last[job] = a.id;
  return a;
}
const tell = (f: Frame, a: Attempt, text = "") => {
  f.set[a.job] = { state: a.state, ...(text ? { text } : {}) };
};

/** Starts jobs by hand: a graph's first ones, or part of a run again. */
export function start(g: Graph, p: Progress, jobs = g.first): Attempt[] {
  const f: Frame = { log: [], set: {}, fired: [] };
  const out = jobs.map((n) => {
    const a = begin(p, n, []);
    a.try = p.tries[n] = 1;
    tell(f, a);
    f.log.push(`${n} running`);
    return a;
  });
  p.frames.push(f);
  return out;
}

/**
 * Moves a run on. `ended` are attempts that just passed or failed, `rested` are ones whose backoff is over.
 * Returns the attempts to start now: "running" ones at once, "backoff" ones after their wait.
 */
export function advance(
  g: Graph,
  p: Progress,
  ended: Attempt[],
  rested: Attempt[] = [],
): Attempt[] {
  const f: Frame = { log: [], set: {}, fired: [] },
    out: Attempt[] = [];
  const at = (id: number) => p.attempts[id],
    live = (a: Attempt) => p.now[a.job] === a.id;
  const limit = (n: string) => g.jobs.get(n)!.tries;
  for (const a of ended) {
    const how = [a.code ? `exit ${a.code}` : "", took(a)].filter(Boolean).join(", ");
    tell(f, a, how);
    f.log.push(
      `${a.job} ${a.state}${how && ": " + how}${a.json === undefined ? "" : ": " + JSON.stringify(a.json)}`,
    );
  }
  // A job that runs out of tries ends right here, which can set off more lines.
  for (let fresh = ended; fresh.length || p.later.length;) {
    const starts = new Map<string, Set<Attempt>>(
        p.later.map((l) => [l.to, new Set(l.causes.map(at))]),
      ),
      waiting = new Set(starts.keys()),
      before = f.log.length;
    p.later = [];
    const e = ends(g, p);
    for (const l of g.lines) {
      const why = holds(l.when, e)?.map((n) => current(p, n)!);
      if (!why || !why.some((a) => fresh.includes(a))) continue;
      for (const c of why) if (c.job !== l.to || !c.spent) c.seen = true; // some line reacts to it
      const s = starts.get(l.to) || new Set();
      why.forEach((c) => s.add(c));
      starts.set(l.to, s);
    }
    fresh = [];
    const asked = [...starts]
      .map(([to, s]) => ({ to, causes: [...s], old: current(p, to) }))
      .map((x) => ({
        ...x,
        loop: !!x.old && x.causes.some((c) => c === x.old || c.from.includes(x.old!.id)),
      }));
    const rest = (to: string, old: Attempt) =>
      g.tasks
        .filter((n) => n !== to && together(g, n, to) && current(p, n)?.from.includes(old.id))
        .map((n) => current(p, n)!);
    // Loops first: they clear results that other lines would otherwise build on.
    for (const { to, causes, old, loop } of asked.sort((a, b) => +b.loop - +a.loop)) {
      if (p.attempts[p.last[to]]?.spent) continue;
      const spent = (p.tries[to] || 0) >= limit(to);
      if (loop) {
        if (!live(old!) || !over(old)) continue; // another loop got there first
        const others = rest(to, old!),
          busy = others.filter((a) => a.state === "running" && !rested.includes(a));
        if (busy.length) {
          if (!waiting.has(to))
            f.log.push(`${to} waits for ${busy.map((a) => a.job).join(", ")} to finish`);
          p.later.push({ to, causes: causes.map((c) => c.id) });
          continue;
        }
        if (!spent)
          for (const a of others) {
            if (a.state === "backoff") {
              p.tries[a.job]--;
              f.log.push(`${a.job} cancelled: going round again`);
            }
            delete p.now[a.job];
            if (!ended.includes(a)) f.set[a.job] = { state: "waiting" }; // one that just ended still shows how
          }
      } else if (old) continue;
      else if (
        causes.some(
          (c) =>
            together(g, c.job, to) &&
            (!live(c) ||
              p.later.some((l) => together(g, l.to, c.job) && c.from.includes(p.now[l.to]))),
        )
      )
        continue; // this round is over
      for (const c of causes) f.fired.push([c.job, to]);
      const a = begin(p, to, causes);
      if (spent) {
        a.state = "fail";
        a.spent = true;
        a.try = p.tries[to];
        fresh.push(a);
        tell(f, a, "exhausted");
        f.log.push(`${to} fail: exhausted after ${limit(to)} ${limit(to) === 1 ? "try" : "tries"}`);
        continue;
      }
      a.try = p.tries[to] = (p.tries[to] || 0) + 1;
      a.wait = pause(g.jobs.get(to)!.backoff, a.try) || undefined;
      if (a.wait) {
        a.state = "backoff";
        tell(f, a, a.wait);
        f.log.push(`${to} waits ${a.wait} before try ${a.try} of ${limit(to)}`);
      } else {
        tell(f, a, a.try > 1 ? `try ${a.try}` : "");
        f.log.push(`${to} running${a.try > 1 ? `, try ${a.try} of ${limit(to)}` : ""}`);
      }
      out.push(a);
    }
    if (!fresh.length && (before === f.log.length || p.later.length)) break; // what's left waits for a job to end
  }
  for (const a of rested)
    if (live(a) && a.state === "backoff") {
      a.state = "running";
      tell(f, a, `try ${a.try}`);
      f.log.push(`${a.job} running, try ${a.try} of ${limit(a.job)}`);
      out.push(a);
    }
  p.frames.push(f);
  return out.filter(live);
}

/** How a finished run went. It fails if a job ran out of tries, or failed with no line reacting. */
export function verdict(g: Graph, p: Progress) {
  const last = g.tasks.flatMap((n) => (p.last[n] === undefined ? [] : [p.attempts[p.last[n]]])),
    names = (as: Attempt[]) => as.map((a) => a.job);
  const spent = names(last.filter((a) => a.spent)),
    lost = names(last.filter((a) => a.state === "fail" && !a.spent && !a.seen)),
    never = g.tasks.filter((n) => p.last[n] === undefined);
  return {
    done: spent.length || lost.length ? ("fail" as const) : ("pass" as const),
    spent,
    lost,
    never,
  };
}
const list = (xs: string[]) =>
  xs.length < 4 ? xs.join(", ") : xs.slice(0, 3).join(", ") + ` and ${xs.length - 3} more`;
export function summary(v: ReturnType<typeof verdict>): string {
  const why = [
    v.spent.length && `${list(v.spent)} ran out of tries`,
    v.lost.length && `nothing reacts to ${list(v.lost)} failing`,
  ]
    .filter(Boolean)
    .join(", and ");
  return `Run ${v.done === "pass" ? "passed" : `failed: ${why}`}${v.never.length ? `. Never ran: ${list(v.never)}` : ""}`;
}

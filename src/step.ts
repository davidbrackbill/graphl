import { elsewhere, ev, isData, kind, left, mentioned, obeys, otherwise, runsIn, side, truthy } from "./evaluate.ts";
import { type Expr, type Graph, type Json, type Live, type State, type Step, kids } from "./types.ts";

export interface Outcome { state: "pass" | "fail"; value?: Json; why?: string }

// Everything after a task, without going round a loop.
export const forward = (g: Graph, b: string): string[] => {
  const seen = new Set<string>(), todo = [b];
  while (todo.length) { const a = todo.pop()!; for (const n of g.next.get(a) || []) if (!seen.has(n) && n !== b && (g.when.get(n) || []).some(c => c.src.includes(a))) { seen.add(n); todo.push(n); } }
  return [...seen];
};
// What the graph says should happen next to the tasks still waiting.
export function step(g: Graph, live: Live): Step {
  const out: Step = { start: [], skipped: [], blocked: [], held: [], again: [], waits: [] }, st = (n: string): State => live.state?.[n] ?? "waiting";
  for (const n of g.tasks) {
    if (st(n) !== "waiting") continue;
    const conds = g.when.get(n) || [];
    const no = conds.filter(c => !(c.plain ? c.src.every(s => otherwise(g, s, live)) : truthy(ev(g, c.e, live))));
    if (!no.length) out.start.push(n);
    else if (conds.every(c => c.src.every(s => !["waiting", "running"].includes(st(s)))))
      if (no.some(c => runsIn(c.e).some(r => elsewhere(g, live, r).going))) out.waits.push(n);      // that run could still make it true
      else out[no.some(c => c.plain && c.src.some(s => ["fail", "blocked"].includes(st(s)))) ? "blocked" : "skipped"].push(n);
  }
  // Go again: once a backward edge is true, reset its target and all that follows, up to task[rounds] rounds.
  if (g.back.size) {
    if (out.skipped.length || out.blocked.length) out.start = [];
    const over = (n: string) => !["waiting", "running"].includes(st(n));
    for (const [b, conds] of g.back) {
      if (!conds.some(c => c.src.every(over) && (c.plain ? c.src.every(a => otherwise(g, a, live)) : truthy(ev(g, c.e, live))))) continue;
      if (!left(g, b, live)) continue;
      const all = [...new Set([b, ...forward(g, b)])];
      out.start = out.start.filter(n => !all.includes(n));
      if (!all.some(n => st(n) === "running")) out.again.push({ to: b, tasks: all });
    }
  }
  // Hold back any start that would turn a true rule false.
  const now = { ...live, state: { ...live.state } };
  out.start = out.start.filter(n => {
    const then = { ...now, state: { ...now.state, [n]: "running" as State } };
    if (g.rules.some(r => obeys(g, r, now) && !obeys(g, r, then))) { out.held.push(n); return false; }
    now.state = then.state; return true;
  });
  return out;
}
// The words a task may answer with: the ones its outgoing edges ask about.
export function choices(g: Graph, n: string): string[] {
  const out = new Set<string>(), dive = (e: Expr): void => {
    if (e.op === "at") return;
    if (e.op === "look" && kind(g, e.path) === "data" && e.path.length === 1 && side(g, e) === "pass" && mentioned(g, e.a).includes(n)) out.add(e.path[0]);
    kids(e).forEach(dive);
  };
  for (const c of [...g.when.values(), ...g.back.values()].flat()) if (!c.plain) dive(c.e);
  return [...out];
}
// How a task ended, from what it answered.
// A failure can have an answer too: pass failed = true, or answer "fail" followed by the rest, as in fail {"reason": "slow"}.
export function outcome(g: Graph, n: string, v?: Json, failed = false): Outcome {
  if (failed) return v === undefined || v === null || v === "" ? { state: "fail" } : { state: "fail", value: v };
  const f = typeof v === "string" && /^fail\s+(.+)$/s.exec(v);
  if (f) { let x: Json = f[1]; try { x = JSON.parse(f[1]) as Json; } catch {} return { state: "fail", value: x }; }
  if (v === undefined || v === null || v === "" || v === "pass") return { state: "pass" };
  if (v === "fail") return { state: "fail" };
  const words = choices(g, n);
  const open = [...g.when.values()].flat().some(c => c.src.includes(n) && (c.plain || JSON.stringify(c.e).includes(`{"op":"else","v":"${n}"}`)));
  if (typeof v === "string" && words.length && !words.includes(v) && !open) return { state: "fail", why: `answered "${v.slice(0, 60)}", expected ${words.join(" or ")}` };
  return { state: "pass", value: v };
}

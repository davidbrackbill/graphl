import { parser } from "./parse.ts";
import { evaluate, holds } from "./step.ts";
import type { Graph, Guard, Values } from "./types.ts";

function known(g: Graph, name: string) {
  if (!g.inputs.has(name)) throw Error("Unknown node " + name);
}
function traverse(g: Graph, roots: string[], back: boolean, deep: boolean) {
  const edges = back ? g.prev : g.next;
  const found = new Set<string>();
  const todo = [...roots];
  for (const n of todo)
    for (const m of edges.get(n)!) {
      if (found.has(m)) continue;
      found.add(m);
      if (deep) todo.push(m);
    }
  return found;
}

export function condition(g: Graph, source: string) {
  const p = parser(source.trim());
  const w = p.guard();
  if (!p.done()) throw Error("Ask about a single condition");
  for (const t of w.terms) known(g, t.name);
  return w;
}

export function query(g: Graph, source: string, values: Values = {}) {
  const s = source.trim();
  const m = /^(?:([.:])\s*(\w+)|(\w+)\s*([.:]))$/.exec(s);
  if (m) {
    const n = m[2] || m[3];
    known(g, n);
    const found = traverse(g, [n], !!m[1], (m[1] || m[4]) === ":");
    return { nodes: g.names.filter((n) => found.has(n)), origin: n };
  }
  const guard = condition(g, s);
  return { nodes: guard.terms.map((t) => t.name), guard, yes: holds(guard, values) };
}

export type Search = { status: "possible"; choices: Values } | { status: "impossible" | "limit" };

/** Outcomes only accumulate. Any witness can be replayed in topological order.
 * Ignore unrelated nodes and never report impossibility after a cutoff. */
export function possible(g: Graph, w: Guard, limit = 10000): Search {
  const roots = w.terms.map((t) => t.name);
  const relevant = traverse(g, roots, true, true);
  for (const n of roots) relevant.add(n);
  const stack: Values[] = [{}];
  while (stack.length) {
    if (--limit < 0) return { status: "limit" };
    const choices = stack.pop()!;
    const { values, ready } = evaluate(g, choices);
    if (holds(w, values)) return { status: "possible", choices };
    if (
      w.terms.filter((t) => values[t.name] === undefined || values[t.name] === t.value).length <
      w.need
    )
      continue;
    const n = ready.find((n) => relevant.has(n));
    if (n) stack.push({ ...choices, [n]: false }, { ...choices, [n]: true });
  }
  return { status: "impossible" };
}

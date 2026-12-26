import { bad, parser } from "./parse.ts";
import type { Graph, Guard } from "./types.ts";

const namesOf = (guard: Guard) => guard.terms.map((t) => t.name);

/** Expand links into a named chain to its first stage. Its name is a derived output. */
export function load(source: string): Graph {
  const p = parser(source);
  const chains: ReturnType<typeof p.chain>[] = [];
  const inputs = new Map<string, Guard[]>();
  const entries = new Map<string, string[]>();
  const outputs = new Map<string, string[]>();
  const owners = new Map<string, string>();
  while (!p.done()) {
    const c = p.chain();
    chains.push(c);
    const { line, label, stages } = c;
    for (const n of stages.flatMap(namesOf)) if (!inputs.has(n)) inputs.set(n, []);
    if (!label) continue;
    if (entries.has(label)) bad(line, label + " is named twice");
    if (!inputs.has(label)) inputs.set(label, []);
    entries.set(label, namesOf(stages[0]));
    outputs.set(label, namesOf(stages.at(-1)!));
    for (const n of stages.flatMap(namesOf)) {
      if (owners.has(n)) bad(line, n + " is already inside " + owners.get(n));
      owners.set(n, label);
    }
  }
  if (!inputs.size) bad(1, "Add at least one node");
  const names = [...inputs.keys()];
  const sets = () => new Map(names.map((n) => [n, new Set<string>()]));
  const prev = sets(),
    next = sets();
  const locations = new Map<string, number>();
  function link(a: string, b: string, line: number) {
    prev.get(b)!.add(a);
    next.get(a)!.add(b);
    locations.set(a + " " + b, line);
  }
  for (const { line, label, stages } of chains) {
    for (const n of stages.flatMap(namesOf)) {
      if (label && entries.has(n)) bad(line, "Named chains cannot contain other chains");
      if (owners.has(n) && owners.get(n) !== label)
        bad(line, n + " is inside " + owners.get(n) + ". Use the chain name here");
    }
    for (let i = 1; i < stages.length; i++) {
      const guard = stages[i - 1];
      for (const target of namesOf(stages[i]))
        for (const n of entries.get(target) ?? [target]) {
          inputs.get(n)!.push(guard);
          for (const t of guard.terms) link(t.name, n, line);
        }
    }
    if (label) for (const n of outputs.get(label)!) link(n, label, line);
  }
  // A single topological order is enough to evaluate any set of choices.
  const order: string[] = [];
  const remaining = new Map(names.map((n) => [n, prev.get(n)!.size]));
  for (const n of names) if (!remaining.get(n)) order.push(n);
  for (const n of order)
    for (const m of next.get(n)!) {
      remaining.set(m, remaining.get(m)! - 1);
      if (!remaining.get(m)) order.push(m);
    }
  if (order.length !== names.length) {
    const path: string[] = [];
    let n = names.find((n) => remaining.get(n))!;
    while (!path.includes(n)) {
      path.push(n);
      n = [...prev.get(n)!].find((m) => remaining.get(m))!;
    }
    const cycle = [...path.slice(path.indexOf(n)), n].reverse();
    bad(locations.get(cycle[0] + " " + cycle[1])!, "Cycle through " + cycle.join(" >> "));
  }
  return { names, order, inputs, outputs, prev, next };
}

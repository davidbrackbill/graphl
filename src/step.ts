import type { Graph, Guard, State, Values } from "./types.ts";

export function holds(guard: Guard, values: Values) {
  return guard.terms.filter((t) => values[t.name] === t.value).length >= guard.need;
}

/** Replay a partial assignment. No value is invented for a node that was never reached. */
export function evaluate(g: Graph, choices: Values = {}): State {
  const values: Values = {};
  const ready: string[] = [];
  for (const name of g.order) {
    const output = g.outputs.get(name);
    if (output) {
      if (output.some((n) => values[n] === false)) values[name] = false;
      else if (output.every((n) => values[n] === true)) values[name] = true;
      continue;
    }
    const inputs = g.inputs.get(name)!;
    if (inputs.length && !inputs.some((w) => holds(w, values))) continue;
    if (typeof choices[name] === "boolean") values[name] = choices[name];
    else ready.push(name);
  }
  for (const name of Object.keys(choices)) {
    if (!g.inputs.has(name)) throw Error("Unknown node " + name);
    if (g.outputs.has(name)) throw Error(name + " is the result of a named chain");
    if (!Object.hasOwn(values, name)) throw Error("No reachable Boolean choice for " + name);
  }
  return { values, ready };
}

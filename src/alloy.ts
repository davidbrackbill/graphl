import type { Graph, Guard } from "./types.ts";

/** An Alloy instance is a complete assignment over exactly the reachable nodes.
 * Guard matches are monotone, so final assignments suffice for possibility queries. */
export function alloy(g: Graph, ask?: Guard) {
  const id = (n: string) => "N_" + n;
  const bit = (v: boolean) => (v ? "Yes" : "No");
  const guard = ({ terms, need }: Guard) => {
    const matches = terms.map((t) => id(t.name) + ".answer = " + bit(t.value));
    if (need === terms.length) return "(" + matches.join(" and ") + ")";
    if (need === 1) return "(" + matches.join(" or ") + ")";
    const nodes = terms.map((t, i) => "(" + matches[i] + " => " + id(t.name) + " else none)");
    return "(#(" + nodes.join(" + ") + ") >= " + need + ")";
  };
  const width = Math.max(4, 1 + Math.ceil(Math.log2(g.names.length + 1)));
  const scope = ` for exactly ${g.names.length} Node, ${width} Int`;
  const lines = [
    "// Graphl • each instance is one complete scenario. No answer means unreached.",
    "abstract sig Bit {}",
    "one sig Yes, No extends Bit {}",
    "abstract sig Node { answer: lone Bit }",
    "one sig " + g.names.map(id).join(", ") + " extends Node {}",
    "",
    "fact Model {",
  ];
  for (const n of g.order) {
    const output = g.outputs.get(n);
    if (output) {
      for (const v of [true, false]) {
        const parts = output.map((m) => id(m) + ".answer = " + bit(v));
        lines.push(`  (${id(n)}.answer = ${bit(v)}) iff (${parts.join(v ? " and " : " or ")})`);
      }
    } else {
      const inputs = g.inputs.get(n)!;
      lines.push(
        "  (some " +
          id(n) +
          ".answer)" +
          (inputs.length ? " iff (" + inputs.map(guard).join(" or ") + ")" : ""),
      );
    }
  }
  lines.push("}", "");
  if (ask) lines.push("run possible { " + guard(ask) + " }" + scope);
  for (const n of g.names) lines.push("run reach_" + n + " { some " + id(n) + ".answer }" + scope);
  return lines.join("\n");
}

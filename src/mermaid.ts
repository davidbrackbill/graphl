import type { Graph, State } from "./types.ts";

/** Numeric ids keep Mermaid keywords and node names in separate namespaces. */
export function mermaid(
  g: Graph,
  state?: State,
  highlight: string[] = [],
  direction: "LR" | "TB" = "LR",
) {
  const ids = new Map(g.names.map((n, i) => [n, "n" + i]));
  const lines = ["flowchart " + direction];
  const ready = new Set(state?.ready);
  const focus = new Set(highlight);
  for (const n of g.names) {
    const id = ids.get(n)!;
    const value = state?.values[n];
    const status = value !== undefined ? String(value) : ready.has(n) ? "ready" : "";
    const label = '"' + n + (status ? " · " + status : "") + '"';
    lines.push("  " + id + (g.outputs.has(n) ? "([" + label + "])" : "[" + label + "]"));
    const fill =
      value === true
        ? "#c3f0dc"
        : value === false
          ? "#e2dafa"
          : ready.has(n)
            ? "#fff0a8"
            : "#ffffff";
    const stroke = focus.has(n) ? "#135ee8,stroke-width:4px" : "#242728,stroke-width:1.5px";
    lines.push(`  style ${id} fill:${fill},color:#191c21,stroke:${stroke}`);
  }
  // Distinct junctions preserve the difference between (a AND b) OR c and a OR b OR c.
  let gate = 0;
  for (const n of g.names) {
    const id = ids.get(n)!;
    for (const m of g.outputs.get(n) ?? []) lines.push(`  ${ids.get(m)} -.-> ${id}`);
    for (const { terms, need } of g.inputs.get(n)!) {
      let target = id;
      if (terms.length > 1) {
        target = "g" + gate++;
        const label =
          need === terms.length ? "all" : need === 1 ? "any" : need + " of " + terms.length;
        lines.push(`  ${target}{"${label}"} --> ${id}`);
      }
      for (const t of terms) {
        const branches = [...g.next.get(t.name)!].some((m) =>
          g.inputs.get(m)!.some((w) => w.terms.some((x) => x.name === t.name && !x.value)),
        );
        const label = t.value ? (branches ? "|true|" : "") : "|false|";
        lines.push(`  ${ids.get(t.name)} -->${label} ${target}`);
      }
    }
  }
  return lines.join("\n");
}

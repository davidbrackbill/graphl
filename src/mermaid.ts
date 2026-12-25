import { took } from "./step.ts";
import type { Attempt, Graph, Progress, State } from "./types.ts";

const LOOK: Record<State, string> = {
  waiting: "fill:#fff,stroke:#999,color:#666,stroke-dasharray:4 4",
  backoff: "fill:#fff,stroke:#000,color:#000,stroke-dasharray:4 4",
  running: "fill:#ffe600,stroke:#000,color:#000",
  pass: "fill:#000,stroke:#000,color:#fff",
  fail: "fill:#c9200f,stroke:#c9200f,color:#fff",
};
const clean = (s: string) =>
  s
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/[&#"<>`\\[\]{}|*_~$%;]/g, (c) => `#${c.charCodeAt(0)};`);
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

/** A try in words: how it ended and how long it took, then the most telling thing it printed. */
export function told(a: Attempt): [string, string] {
  if (a.spent) return ["exhausted: no tries left", ""];
  if (a.state === "backoff") return [`waits ${a.wait} before try ${a.try}`, ""];
  const how = [a.state === "fail" && a.code ? `fail, exit ${a.code}` : a.state, took(a)]
    .filter(Boolean)
    .join(", ");
  return [how, a.said || (a.json === undefined ? "" : JSON.stringify(a.json))];
}

/** Every go at a job. A wait that was cancelled doesn't count. */
export const tries = (p: Progress, n: string) =>
  p.attempts.filter((a) => a.job === n && (a.state !== "backoff" || p.now[n] === a.id));

/**
 * A run as a Mermaid flowchart; without one, just the graph.
 * detail: each job lists what happened on every try.
 * replay: the front matter says what every job was doing at each step, for mermaid-run.js to play back.
 */
export function mermaid(g: Graph, p?: Progress, { detail = false, replay = true } = {}): string {
  const id = (n: string) =>
    /^(end|graph|flowchart|subgraph|style|linkStyle|class|classDef|click|default|direction|call|href|[ox])$/i.test(
      n,
    )
      ? n + "_"
      : n;
  // Going round a loop clears results, but here a job keeps the look of the last thing that happened to it.
  const st = (n: string): State =>
      (detail
        ? p && tries(p, n).at(-1)?.state
        : p?.frames.findLast((f) => f.set[n])?.set[n].state) ?? "waiting",
    used = (Object.keys(LOOK) as State[]).filter((s) => g.tasks.some((n) => st(n) === s));
  const past = (n: string) =>
    p!.frames
      .flatMap((f, i) =>
        f.set[n]
          ? [
              `${i + 1} ${f.set[n].state}${f.set[n].text ? " " + f.set[n].text!.replace(/,/g, "") : ""}`,
            ]
          : [],
      )
      .join(", ");
  const steps = g.edges.map((e) =>
    p && replay
      ? p.frames.flatMap((f, i) =>
          f.fired.some(([a, b]) => a === e.a && b === e.b) ? [i + 1] : [],
        )
      : [],
  );
  const label = (n: string) => {
    if (!p) return n;
    const all = tries(p, n),
      shown = all.slice(-4);
    if (!detail) return `${n}<br/>${st(n)}`;
    if (!all.length) return `${n}<br/>hasn't run`;
    return [
      n,
      ...(all.length > 4 ? [`${all.length - 4} earlier`] : []),
      ...shown.flatMap((a, i) => {
        const [how, said] = told(a);
        return [
          (all.length > 1 && !a.spent ? `${all.length - shown.length + i + 1}. ` : "") + how,
          ...(said ? [clean(cut(said, 60))] : []),
        ];
      }),
    ].join("<br/>");
  };
  const plays = p && replay;
  return [
    ...(plays
      ? [
          "---",
          "config:",
          "  run:",
          ...g.tasks.filter(past).map((n) => `    ${id(n)}: "${past(n)}"`),
          ...(steps.some((s) => s.length) ? ["  runEdges:"] : []),
          ...steps.flatMap((s, i) => (s.length ? [`    e${i + 1}: "${s.join(", ")}"`] : [])),
          "---",
        ]
      : []),
    detail ? "flowchart TB" : "flowchart LR",
    ...g.tasks.map((n) => `  ${id(n)}["${label(n)}"]`),
    ...g.edges.map(
      (e, i) =>
        `  ${id(e.a)} ${steps[i].length ? `e${i + 1}@` : ""}-->${e.label ? `|"${clean(e.label)}"|` : ""} ${id(e.b)}`,
    ),
    ...steps.flatMap((s, i) => (s.length ? [`  e${i + 1}@{ step: ${s[0]} }`] : [])),
    ...(p ? used.map((s) => `  classDef ${s} ${LOOK[s]}`) : []),
    ...(p
      ? used.map(
          (s) =>
            `  class ${g.tasks
              .filter((n) => st(n) === s)
              .map(id)
              .join(",")} ${s}`,
        )
      : []),
  ].join("\n");
}

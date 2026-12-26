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
  if (a.state === "backoff") return [`waits ${a.wait} before try ${a.try}`, ""];
  const how = a.state === "fail" && a.code ? `fail, exit ${a.code}` : a.state;
  return [[how, took(a)].filter(Boolean).join(", "), a.said || ""];
}
/** Every go at a job. */
export const tries = (p: Progress, n: string) => p.attempts.filter((a) => a.job === n);

/**
 * A run as a Mermaid flowchart; without one, just the graph. A named chain is a box around its jobs.
 * detail: each job lists what happened on every try.
 * replay: the front matter says what every job was doing at each step, for mermaid-run.js to play back.
 */
export function mermaid(g: Graph, p?: Progress, { detail = false, replay = true } = {}): string {
  const taken =
    /^(end|graph|flowchart|subgraph|style|linkStyle|class|classDef|click|default|direction|call|href|[ox])$/i;
  function id(n: string) {
    if (n.includes("@")) return "history__" + n.replace("@", "__");
    if (!n) return "whole_graph";
    if (/^\d/.test(n)) return "ends_" + n;
    return taken.test(n) ? n + "_" : n;
  }
  const chains = g.tasks.filter((n) => g.jobs.get(n)!.holds);
  const jobs = g.tasks.filter((n) => !g.jobs.get(n)!.holds);
  // Trying a chain again clears its jobs, but here a job keeps the look of the last thing that happened to it.
  const last = (n: string) => p?.frames.findLast((f) => f.set[n])?.set[n].state;
  const st = (n: string): State => last(n) ?? "waiting";
  const used = (Object.keys(LOOK) as State[]).filter((s) => jobs.some((n) => st(n) === s));
  const plays = p && replay;
  const past = (n: string) =>
    p!.frames
      .flatMap((f, i) => {
        const x = f.set[n];
        return x ? [`${i + 1} ${x.state}${x.text ? " " + x.text.replace(/,/g, "") : ""}`] : [];
      })
      .join(", ");
  const steps = g.edges.map((e) =>
    plays
      ? p.frames.flatMap((f, i) =>
          f.fired.some(([a, b]) => a === e.a && b === e.b) ? [i + 1] : [],
        )
      : [],
  );

  function label(n: string): string {
    if (!p) return n;
    const all = tries(p, n);
    if (!detail) return `${n}<br/>${st(n)}`;
    if (!all.length) return `${n}<br/>${p.over ? "never ran" : "waiting"}`;
    const shown = all.slice(-4);
    const lines = shown.flatMap((a) => {
      const [how, said] = told(a);
      return [(all.length > 1 ? `${a.n}. ` : "") + how, ...(said ? [clean(cut(said, 60))] : [])];
    });
    return [n, ...(all.length > 4 ? [`${all.length - 4} earlier`] : []), ...lines].join("<br/>");
  }
  function title(n: string): string {
    const a = p && tries(p, n).at(-1);
    const { tries: most } = g.jobs.get(n)!;
    if (!a || !detail) return most > 1 ? `${n}, up to ${most} tries` : n;
    return [n, a.try > 1 ? `try ${a.try}` : "", told(a)[0]].filter(Boolean).join(", ");
  }
  const node = (n: string) => `  ${id(n)}["${label(n)}"]`;
  const arrow = (e: Graph["edges"][number], i: number) =>
    `  ${id(e.a)} ${steps[i].length ? `e${i + 1}@` : ""}-->${e.label ? `|"${clean(e.label)}"|` : ""} ${id(e.b)}`;
  const played = plays ? jobs.filter(past) : [];
  const ends = [...new Set(g.edges.map((e) => e.b).filter((n) => /^\d/.test(n)))];

  return [
    ...(plays
      ? [
          "---",
          "config:",
          "  run:",
          ...played.map((n) => `    ${id(n)}: "${past(n)}"`),
          ...(steps.some((s) => s.length) ? ["  runEdges:"] : []),
          ...steps.flatMap((s, i) => (s.length ? [`    e${i + 1}: "${s.join(", ")}"`] : [])),
          "---",
        ]
      : []),
    detail ? "flowchart TB" : "flowchart LR",
    ...g.history.map((n) => {
      const code = p?.history?.[n];
      const status = code === undefined ? "no result" : "exit " + code;
      return `  ${id(n)}(["${n}${p ? "<br/>" + status : ""}"])`;
    }),
    ...chains.flatMap((n) => [
      `  subgraph ${id(n)}["${title(n)}"]`,
      ...g.jobs.get(n)!.holds!.map((m) => "  " + node(m)),
      "  end",
    ]),
    ...jobs.filter((n) => !g.jobs.get(n)!.scope).map(node),
    ...(g.edges.some((e) => !e.a)
      ? [`  ${id("")}(["${p?.over && detail ? `graph over, exit ${p.over.code}` : "graph over"}"])`]
      : []),
    ...ends.map((n) => `  ${id(n)}(["ends with ${n}"])`),
    ...g.edges.map(arrow),
    ...steps.flatMap((s, i) => (s.length ? [`  e${i + 1}@{ step: ${s[0]} }`] : [])),
    ...chains.map((n) => `  style ${id(n)} fill:#f2f2f2,stroke:#000,color:#000`),
    ...[...(g.edges.some((e) => !e.a) ? [""] : []), ...ends].map(
      (n) => `  style ${id(n)} fill:#fff,stroke:#000,color:#000`,
    ),
    ...(p ? used.map((s) => `  classDef ${s} ${LOOK[s]}`) : []),
    ...(p
      ? used.map(
          (s) =>
            `  class ${jobs
              .filter((n) => st(n) === s)
              .map(id)
              .join(",")} ${s}`,
        )
      : []),
  ].join("\n");
}

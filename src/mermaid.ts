import { ev, mentioned } from "./evaluate.ts";
import { type Condition, type Edge, type Expr, type Graph, type Live, STATES, type State, isState } from "./types.ts";

// Mermaid flowchart. Pass {state} to colour the tasks by where the run is.
// Add {log}, the lines the runner printed, to play the run back: each edge gets the step
// it fires in, and the front matter says what every task was doing at each step.
export function mermaid(g: Graph, { log, ...live }: Live & { log?: string[] } = {}): string {
  const LOOK: Partial<Record<State, string>> = { running: "fill:#ffe600,stroke:#000,color:#000", pass: "fill:#000,stroke:#000,color:#fff", fail: "fill:#c9200f,stroke:#c9200f,color:#fff", skipped: "fill:#fff,stroke:#777,color:#555,stroke-dasharray:4 4", blocked: "fill:#fff,stroke:#c9200f,color:#b3150c,stroke-dasharray:4 4" };
  const id = (n: string) => /^(end|graph|flowchart|subgraph|style|linkStyle|class|classDef|click|default|direction|call|href|[ox])$/i.test(n) ? n + "_" : n;
  const st = (n: string): State => live.state?.[n] ?? "waiting", used = STATES.filter(s => LOOK[s] && g.tasks.some(n => st(n) === s));
  const play = log && playback(g, log, live);
  return [...(play ? ["---", "config:", "  run:", ...play.tasks.map(([n, s]) => `    ${id(n)}: "${s}"`), "  runEdges:", ...play.steps.flatMap((x, i) => x.length ? [`    e${i + 1}: "${x.join(", ")}"`] : []), "---"] : []),
    "flowchart LR",
    ...g.tasks.map(n => `  ${id(n)}["${n}${st(n) === "waiting" ? "" : "<br/>" + st(n)}"]`),
    ...g.edges.map((e, i) => `  ${id(e.a)} ${play?.steps[i]?.length ? `e${i + 1}@` : ""}-->${e.label ? `|"${e.label.replace(/"/g, "#quot;").replace(/</g, "#lt;").replace(/>/g, "#gt;")}"|` : ""} ${id(e.b)}`),
    ...(play ? g.edges.flatMap((e, i) => play.steps[i].length ? [`  e${i + 1}@{ step: ${play.steps[i][0]} }`] : []) : []),
    ...used.map(s => `  classDef ${s} ${LOOK[s]}`),
    ...used.map(s => `  class ${g.tasks.filter(n => st(n) === s).map(id).join(",")} ${s}`)].join("\n");
}
// Turns a run's log into steps. A step begins each time a batch of tasks starts.
type Ended = Record<string, { s: State; at: number }>;
function playback(g: Graph, log: string[], live: Live) {
  const seen = new Map<string, { at: number; s: string }[]>(g.tasks.map(n => [n, []])), starts: Record<string, { step: number; at: number; ended: Ended }[]> = {}, ended: Ended = {}, tries: Record<string, number> = {};
  let step = 0, starting = false, at0 = 0;
  for (const line of log) {
    const [, n, s] = /^(\w+) (\w+)/.exec(line) || [];
    if (!n || !seen.has(n) || !isState(s)) continue;
    if (s === "running" && !starting) step++;
    starting = s === "running";
    if (s !== "waiting" && !starting) ended[n] = { s, at: ++at0 };
    const at = starting ? step : step + 1, past = seen.get(n)!;
    if (starting) { (starts[n] ||= []).push({ step, at: ++at0, ended: { ...ended } }); tries[n] = (tries[n] || 0) + 1; }
    if (past.at(-1)?.at === at) past.pop();
    past.push({ at, s: starting && tries[n] > 1 ? `running ${tries[n]}` : s });
  }
  // Every step an edge fired in: its target started, and its source had ended the right way since the target last did.
  const ends = (e: Expr, a: string): readonly string[] => {
    if (e.op === "set") return e.items.filter(x => mentioned(g, x).includes(a)).flatMap(x => ends(x, a));
    const text = JSON.stringify(e), said = [...text.matchAll(/"path":\["(pass|fail|skipped|blocked)"\]/g)].map(m => m[1]);
    return text.includes('"op":"not"') && said.length || [...text.matchAll(/"path":\["(\w+)"\]/g)].some(m => g.names.has(m[1])) ? STATES : said.length ? said : ["pass"];
  };
  const kept = (e: Expr): (string | number)[] => { const v = ev(g, e.op === "*" || e.op === "count" ? e.a : e, live); return typeof v === "boolean" ? [] : v.items; };
  const fires = ({ a, b }: Edge) => (starts[b] || []).filter((r, i, all) => {
    const end = r.ended[a]; if (!end || end.at < (all[i - 1]?.at ?? -1)) return false;
    const hit = (c: Condition) => c.src.includes(a) && (c.plain ? end.s === "pass" : ends(c.e, a).includes(end.s));
    return (g.back.get(b) || []).some(hit) || (g.when.get(b) || []).some(c => hit(c) && (c.plain || i < all.length - 1 || kept(c.e).includes(a)));
  }).map(r => r.step);
  return { tasks: [...seen].filter(x => x[1].length).map(([n, xs]) => [n, xs.map(x => `${x.at} ${x.s}`).join(", ")]),
    steps: g.edges.map(fires) };
}

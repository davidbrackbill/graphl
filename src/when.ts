import { lex, parser } from "./parse.ts";
import type { Graph, Term, When } from "./types.ts";

/** How each job ended, by name. The whole graph is "". */
export type Codes = Record<string, number | undefined>;

export const jobsIn = (w: When) => [...new Set(w.terms.map((t) => t.job))];

export function words(t: Term): string {
  if (t.not) return t.codes.length ? "fail" : "any code";
  return t.codes.join() === "0" ? "" : `exit ${t.codes.join(" or ")}`;
}
/** The jobs that make it hold right now, or null if it doesn't. */
export function holds(w: When, codes: Codes): string[] | null {
  const ok = w.terms.filter(
    (t) => codes[t.job] !== undefined && t.codes.includes(codes[t.job]!) !== t.not,
  );
  return ok.length >= w.need ? [...new Set(ok.map((t) => t.job))] : null;
}

export interface Answer {
  jobs: string[];
  yes?: boolean;
  because?: string[];
}
/** The left of an arrow is answered yes or no. a. .a a: and :a are answered with jobs. */
export function query(
  g: Graph,
  src: string,
  codes: Codes,
  history?: (ref: string) => number | undefined,
): Answer {
  const s = src.trim();
  const known = (n: string) => {
    if (n && !g.jobs.has(n)) throw Error(`There's no job called ${n}`);
    return n;
  };
  const m = /^(?:([.:])\s*([A-Za-z_]\w*)|([A-Za-z_]\w*)\s*([.:]))$/.exec(s);
  if (m) {
    const n = known(m[2] || m[3]);
    const [near, back] = [(m[1] || m[4]) === ".", !!m[1]];
    const found = near
      ? (back ? g.prev : g.next).get(n)!
      : back
        ? new Set(g.tasks.filter((t) => g.after.get(t)!.has(n)))
        : g.after.get(n)!;
    return { jobs: g.tasks.filter((t) => found.has(t)) };
  }
  let w: When;
  try {
    const p = parser(lex(s));
    w = p.side();
    if (p.at(">>")) throw Error("Ask about one side of the arrow at a time");
    if (!p.at("\n")) throw Error(`Didn't expect ${p.shown()} here`);
  } catch (x) {
    throw Error((x as Error).message.replace(/^Line \d+: /, ""));
  }
  const answers = { ...codes };
  for (const ref of jobsIn(w)) {
    const [name, selector] = ref.split("@");
    known(name);
    if (selector) {
      if (!history) throw Error("Use grpl ask to query run history");
      answers[ref] = history(ref);
    }
  }
  const because = holds(w, answers);
  return { jobs: jobsIn(w), yes: !!because, because: because || [] };
}

/** The exit codes a graph asks about for a job. */
export const choices = (g: Graph, n: string): number[] => [
  ...new Set(g.lines.flatMap((l) => l.when.terms.flatMap((t) => (t.job === n ? t.codes : [])))),
];

/** "1, 0" as a list of exit codes, one per run. */
export function read(text: string): number[] {
  return text.split(",").map((s) => {
    const v = s.trim();
    if (!/^\d+$/.test(v)) throw Error(`Use an exit code${v ? `, not ${v}` : ""}`);
    if (+v > 255) throw Error("An exit code is 0 to 255");
    return +v;
  });
}

import { lex, parser } from "./parse.ts";
import type { Ends, Graph, Json, Test, When } from "./types.ts";

type One = Extract<When, { op: "job" }>;
export const parts = (e: When): One[] => (e.op === "job" ? [e] : e.items.flatMap(parts));
export const jobsIn = (e: When): string[] => [...new Set(parts(e).map((x) => x.v))];

const quote = (v: string | number) =>
  typeof v === "string" && !/^[A-Za-z_]\w*$/.test(v) ? JSON.stringify(v) : String(v);
export function words(t: Test): string {
  switch (t.op) {
    case "code":
      return "exit " + t.v;
    case "has":
      return t.path.join(".");
    case "is":
      return `${t.path.join(".")} ${t.c} ${quote(t.v)}`;
    case "not":
      return "!" + words(t.a);
    default:
      return t.items.map(words).join(t.op === "all" ? " & " : " | ");
  }
}

function fits(t: Test, end: { code?: number; json?: Json }): boolean {
  if (t.op === "code") return end.code === t.v;
  if (t.op === "not") return !fits(t.a, end);
  if (t.op === "all") return t.items.every((x) => fits(x, end));
  if (t.op === "any") return t.items.some((x) => fits(x, end));
  const v = t.path.reduce<Json | undefined>(
    (o, k) =>
      o !== null && typeof o === "object" && !Array.isArray(o) && Object.hasOwn(o, k)
        ? o[k]
        : undefined,
    end.json,
  );
  if (t.op === "has") return Array.isArray(v) ? v.length > 0 : !!v;
  if (t.c === "==" || t.c === "!=")
    return (v !== undefined && String(v) === String(t.v)) === (t.c === "==");
  const n = +t.v;
  return (
    typeof v === "number" &&
    (t.c === "<" ? v < n : t.c === ">" ? v > n : t.c === "<=" ? v <= n : v >= n)
  );
}
/** The jobs that make it hold right now, or null if it doesn't. */
export function holds(e: When, ends: Ends): string[] | null {
  if (e.op === "job") {
    const end = ends[e.v];
    if (!end || (end.state !== "pass" && end.state !== "fail")) return null;
    return (e.test?.op === "code" || (end.state === "fail") === e.fail) &&
      (!e.test || fits(e.test, end))
      ? [e.v]
      : null; // an exit code already says pass or fail
  }
  const ok = e.items.map((x) => holds(x, ends)).filter((x) => x !== null);
  return ok.length >= (e.op === "all" ? e.items.length : e.op === "some" ? e.n : 1)
    ? [...new Set(ok.flat())]
    : null;
}

export interface Answer {
  jobs: string[];
  yes?: boolean;
  because?: string[];
}
/** A condition is answered yes or no. a. .a a: and :a are answered with jobs. */
export function query(g: Graph, src: string, ends: Ends): Answer {
  const s = src.trim(),
    known = (n: string) => {
      if (!g.jobs.has(n)) throw Error(`There's no job called ${n}`);
      return n;
    };
  const m = /^(?:([.:])\s*([A-Za-z_]\w*)|([A-Za-z_]\w*)\s*([.:]))$/.exec(s);
  if (m) {
    const n = known(m[2] || m[3]),
      side = m[1] || m[4],
      back = !!m[1];
    const found =
      side === "."
        ? (back ? g.prev : g.next).get(n)!
        : back
          ? new Set(g.tasks.filter((t) => g.after.get(t)!.has(n)))
          : g.after.get(n)!;
    return { jobs: g.tasks.filter((t) => found.has(t)) };
  }
  let e: When;
  try {
    const p = parser(lex(s));
    e = p.any();
    if (!p.at("\n"))
      throw Error(
        p.at("&")
          ? "For all of them, use braces: {a b}"
          : p.at(">>")
            ? "Ask about one side of the arrow at a time"
            : `Didn't expect ${p.shown(p.here())} here`,
      );
  } catch (x) {
    throw Error((x as Error).message.replace(/^Line \d+: /, ""));
  }
  jobsIn(e).forEach(known);
  const because = holds(e, ends);
  return { jobs: jobsIn(e), yes: !!because, because: because || [] };
}

/** Ways to end a job that are worth trying: one that fits each filter on it. */
export function choices(g: Graph, n: string): string[] {
  const out = new Set<string>();
  const fill = (t: Test, o: Record<string, Json>): void => {
    if (t.op === "all") return t.items.forEach((x) => fill(x, o));
    if (t.op === "any") return fill(t.items[0], o);
    if (t.op === "not" || t.op === "code" || (t.op === "is" && t.c === "!=")) return;
    let at = o;
    for (const k of t.path.slice(0, -1))
      at = at[k] = (typeof at[k] === "object" ? at[k] : {}) as Record<string, Json>;
    at[t.path.at(-1)!] =
      t.op === "has" ? true : t.c === "<" ? +t.v - 1 : t.c === ">" ? +t.v + 1 : t.v;
  };
  for (const l of g.lines)
    for (const e of parts(l.when))
      if (e.v === n && e.test) {
        if (e.test.op === "code") {
          out.add(String(e.test.v));
          continue;
        }
        const o = {};
        fill(e.test, o);
        if (Object.keys(o).length) out.add((e.fail ? "1 " : "") + JSON.stringify(o));
      }
  return [...out];
}

/** '1, 0, {"risk": 3}, 1 {"why": "slow"}' as a list of ways to end, one per try. */
export function read(text: string): { state: "pass" | "fail"; code: number; json?: Json }[] {
  let depth = 0,
    quoted = false;
  const out = [""];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === "\\") {
      out[out.length - 1] += c + (text[++i] ?? "");
      continue;
    }
    if (c === '"') quoted = !quoted;
    if (!quoted && "[{".includes(c)) depth++;
    if (!quoted && "]}".includes(c)) depth--;
    if (c === "," && !depth && !quoted) out.push("");
    else out[out.length - 1] += c;
  }
  return out.map((s) => {
    const m = /^\s*(pass|fail|\d+)?\s*(\{.*\})?\s*$/s.exec(s);
    if (!m || (!m[1] && !m[2]))
      throw Error(
        /^\s*\{/.test(s)
          ? "That JSON isn't complete"
          : `Use an exit code, pass, fail or JSON in { }${s.trim() ? `, not ${s.trim()}` : ""}`,
      );
    const code = m[1] === "fail" ? 1 : +m[1] || 0;
    if (code > 255) throw Error("An exit code is 0 to 255");
    let json: Json | undefined;
    if (m[2])
      try {
        json = JSON.parse(m[2]) as Json;
      } catch {
        throw Error("That JSON isn't complete");
      }
    return { state: code ? "fail" : "pass", code, json };
  });
}

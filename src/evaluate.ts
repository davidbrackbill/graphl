import { lex, parser } from "./parse.ts";
import { type Answer, type Expr, type Filter, type Graph, type Json, type Live, type Rule, type RunRef, type State, type Tasks, type Values, isState, kids } from "./types.ts";

const tasks = (xs: Iterable<string>): Tasks => ({ kind: "tasks", items: [...new Set(xs)] });
const values = (xs: Iterable<number | string>): Values => ({ kind: "values", items: [...new Set(xs)] });

// ---------- evaluate ----------
export const truthy = (v: Answer): boolean => typeof v === "boolean" ? v : v.items.length > 0;
export const hasHole = (e: Expr): boolean => e.op === "?" || kids(e).some(hasHole);
export const walk = (g: Graph, items: string[], dir: "next" | "prev", all?: boolean): Tasks => {
  const seen = new Set<string>(), todo = [...items];
  while (todo.length) for (const n of g[dir].get(todo.pop()!) || []) if (!seen.has(n)) { seen.add(n); if (all) todo.push(n); }
  return tasks(g.tasks.filter(t => seen.has(t)));
};
// A name in [ ] is a state, then a named set, then a value the graph sets, then the task's own output.
export const kind = (g: Graph, path: string[]): "state" | "set" | "table" | "data" => path.length !== 1 ? "data" : isState(path[0]) ? "state" : g.names.has(path[0]) ? "set" : g.tables.has(path[0]) ? "table" : "data";
export const isData = (g: Graph, e: Expr): boolean => e.op === "test" ? kind(g, e.path) !== "table" : e.op === "look" ? kind(g, e.path) === "data" : e.op === "any" ? e.items.some(x => isData(g, x)) : e.op === "not" && isData(g, e.keep);
// A test reads the answers of tasks that passed, or of those that failed when the bracket also says fail.
export const side = (g: Graph, e: Expr): "pass" | "fail" => { for (let x: Expr | undefined = ("a" in e) ? e.a : undefined; x; x = ("a" in x) ? x.a : undefined) if (x.op === "look" && kind(g, x.path) === "state" && x.path[0] === "fail") return "fail"; return "pass"; };
export const dig = (v: Json | undefined, path: string[]): Json | undefined => path.reduce<Json | undefined>((v, k) => v && typeof v === "object" && Object.hasOwn(v, k) ? (v as Record<string, Json>)[k] : undefined, v);

export function solve(g: Graph, e: Expr, live: Live, busy: string[] = []): Answer {           // answer an expression, solving for ? if it has one
  return hasHole(e) ? tasks(g.tasks.filter(t => truthy(ev(g, e, live, t, busy)))) : ev(g, e, live, null, busy);
}
export const elsewhere = (g: Graph, live: Live, run: RunRef): Live => live.at?.(run) || { state: Object.fromEntries(g.tasks.map(n => [n, "pass" as State])), value: {}, rounds: {} };
export const runsIn = (e: Expr): RunRef[] => e.op === "at" ? [e.run] : kids(e).flatMap(runsIn);
export function ev(g: Graph, e: Expr, live: Live, hole: string | null = null, busy: string[] = []): Answer {
  const go = (x: Expr) => ev(g, x, live, hole, busy);
  const set = (x: Expr): string[] => {
    const v = go(x);
    if (typeof v === "boolean") throw Error("a true/false answer can't be used as a set");
    if (v.kind === "values") throw Error("looked-up values can't be used as tasks. To compare one, write task[table == value]");
    return v.items;
  };
  switch (e.op) {
    case "?": return tasks([hole!]);
    case "at": return ev(g, e.a, elsewhere(g, live, e.run), hole, busy);
    case "name": {
      if (g.names.has(e.v)) {
        if (busy.includes(e.v)) throw Error(`${e.v} is defined in terms of itself`);
        return solve(g, g.names.get(e.v)!, live, [...busy, e.v]);
      }
      if (isState(e.v)) return tasks(g.tasks.filter(t => (live.state?.[t] ?? "waiting") === e.v));
      if (g.tasks.includes(e.v)) return tasks([e.v]);
      throw Error(g.tables.has(e.v) ? `"${e.v}" is a table; use it as task[${e.v}]` : `there is no task or name "${e.v}"`);
    }
    case "else": return tasks(otherwise(g, e.v, live) ? [e.v] : []);
    case "set": return tasks(e.items.flatMap(set));
    case "next": return walk(g, set(e.a), "next", e.all);
    case "prev": return walk(g, set(e.a), "prev", e.all);
    case "&": { const b = set(e.b); return tasks(set(e.a).filter(x => b.includes(x))); }
    case "-": { const b = set(e.b); return tasks(set(e.a).filter(x => !b.includes(x))); }
    case "look": {
      const k = kind(g, e.path), name = e.path[0], from = set(e.a), on = side(g, e);
      if (k === "state") return tasks(from.filter(x => (live.state?.[x] ?? "waiting") === name));
      if (k === "set") { const by = set({ op: "name", v: name }); return tasks(from.filter(x => by.includes(x))); }
      if (k === "table") return values(from.flatMap(x => g.tables.get(name)!.get(x) ?? []));
      return tasks(from.filter(x => {                       // the word it said, or a field that isn't false or empty
        const v = live.state?.[x] === on ? live.value?.[x] : undefined, f = dig(v, e.path);
        return e.path.length === 1 && v === name || !(f === undefined || f === null || f === false || f === "" || Array.isArray(f) && !f.length);
      }));
    }
    case "any": return tasks(set(e.a).filter(x => e.items.some(i => set(i).includes(x))));
    case "in": { const by = set(e.by); return tasks(set(e.a).filter(x => by.includes(x))); }
    case "not": {                                         // asking about output only makes sense once there is some
      const out = set(e.keep), from = set(e.a);
      return tasks(from.filter(x => !out.includes(x) && (!isData(g, e.keep) || live.state?.[x] === side(g, e))));
    }
    case "test": {
      const own = kind(g, e.path) === "table";
      const get = (x: string): Json | undefined => own ? g.tables.get(e.path[0])!.get(x) : live.state?.[x] === side(g, e) ? dig(live.value?.[x], e.path) : undefined;
      const fits = (v: Json) => e.c === "==" ? String(v) === String(e.v) : typeof v === "number" && typeof e.v === "number" && (e.c === ">" ? v > e.v : v < e.v);
      return tasks(set(e.a).filter(x => ([get(x) ?? []].flat() as Json[]).some(fits)));
    }
    case "*": {
      const kept = go(e.a);
      if (typeof kept === "boolean" || kept.kind === "values") throw Error("* needs a test, not a lookup");
      return kept.items.length === set(e.a.a).length;
    }
    case "count": { const v = go(e.a); if (typeof v === "boolean") throw Error("can only count a set"); const n = v.items.length; return e.c === "==" ? n === e.n : e.c === ">" ? n > e.n : n < e.n; }
    case "same": { const a = set(e.a), b = set(e.b); return a.length === b.length && a.every(x => b.includes(x)); }
  }
}

// ---------- load a program ----------
export const fixed = (g: Graph, e: Expr, busy: string[] = []): boolean =>                 // names its tasks outright: no states, filters or dots
  e.op === "name" ? (g.names.has(e.v) ? !busy.includes(e.v) && fixed(g, g.names.get(e.v)!, [...busy, e.v]) : !isState(e.v))
    : e.op === "set" ? e.items.every(x => fixed(g, x, busy)) : e.op === "&" || e.op === "-" ? fixed(g, e.a, busy) && fixed(g, e.b, busy) : false;
export const mentioned = (g: Graph, e: Expr, busy: string[] = []): string[] => {           // the tasks a condition names
  switch (e.op) {
    case "name": return g.names.has(e.v) ? (busy.includes(e.v) ? [] : mentioned(g, g.names.get(e.v)!, [...busy, e.v])) : isState(e.v) ? [] : [e.v];
    case "else": return [e.v];
    case "at": return [];
    case "set": return e.items.flatMap(x => mentioned(g, x, busy));
    case "next": case "prev": case "?": throw Error("the left of >> must name its tasks, without . : or ?");
    case "&": case "-": case "same": return [...mentioned(g, e.a, busy), ...mentioned(g, e.b, busy)];
    default: return mentioned(g, e.a, busy);
  }
};
export const label = (e: Expr, many: boolean): string => {
  if (e.op === "at") return label(e.a, many) + (e.run === "last" ? " last run" : ` in run ${e.run}`);
  if (e.op === "*") return (many ? "all " : "") + label(e.a, false);
  if (e.op === "count") return label(e.a, false) + ` ${e.c} ${e.n}`;
  const t = (e: Expr): string => e.op === "else" ? "otherwise" : e.op === "not" ? "not " + t(e.keep) : e.op === "any" ? e.items.map(t).join(" or ") : e.op === "look" ? e.path.join(".")
    : e.op === "test" ? (e.c === "==" ? String(e.v) : `${e.path.join(".")} ${e.c} ${e.v}`.trim()) : "if";
  const more = "a" in e && ["test", "look", "not", "any"].includes(e.a.op) ? label(e.a, false) + " & " : "";
  return (many ? "any " : "") + more + t(e);
};

// Does a condition look at this task's answer, rather than just whether it passed?
export const asks = (g: Graph, e: Expr, n: string): boolean => e.op !== "at" && (e.op === "name" && g.names.has(e.v) ? asks(g, g.names.get(e.v)!, n)
  : ["test", "look", "any", "not"].includes(e.op) && isData(g, e) && side(g, e) === "pass" && mentioned(g, e).includes(n) || kids(e).some(x => asks(g, x, n)));
export const obeys = (g: Graph, r: Rule, live: Live): boolean => truthy(solve(g, r.e, live));
/** The rules that don't hold right now. */
export const broken = (g: Graph, live: Live): Rule[] => g.rules.filter(r => !obeys(g, r, live));

/** Answers a question about a graph, or about where a run of it is. */
export function query(g: Graph, src: string, live: Live = {}): Answer {
  const toks = lex(src);
  if (!toks.length) throw Error("Nothing to answer yet");
  const P = parser(toks), tidy = <T>(f: () => T): T => { try { return f(); } catch (x) { const m = (x as Error).message; throw Error(m[0].toUpperCase() + m.slice(1)); } };
  return tidy(() => {
    const e = P.expr(); P.end();
    const ask = solve(g, e, live); let look: Expr = e, from = live;
    if (e.op === "at") { look = e.a; from = elsewhere(g, live, e.run); }
    if (typeof ask !== "boolean" && ask.kind === "tasks") {                         // the answers too: the part asked about, or all of it
      const path = (look.op === "look" || look.op === "test") && isData(g, look) ? look.path : [];
      ask.shows = Object.fromEntries(ask.items.map(n => [n, { state: from.state?.[n] ?? "waiting", value: dig(from.value?.[n], path) ?? from.value?.[n] }]));
      ask.path = path;
    }
    return ask;
  });
}

// Did this task's answer match one of its conditional edges? A loop that is out of rounds no longer counts.
export function taken(g: Graph, n: string, live: Live): boolean {
  const hit = (e: Expr): boolean => {
    if (e.op === "at") return false;
    if (["test", "look", "any", "not"].includes(e.op)) return holds(e) && mentioned(g, e).includes(n) && (ev(g, e, live) as Tasks).items.includes(n);
    return e.op === "name" ? g.names.has(e.v) && hit(g.names.get(e.v)!) : kids(e).some(hit);
  };
  const holds = (e: Expr): boolean => ["test", "look", "any", "not"].includes(e.op) && (isData(g, e) || holds((e as Filter).a));
  for (const cs of g.when.values()) if (cs.some(c => !c.plain && hit(c.e))) return true;
  for (const [b, cs] of g.back) if (left(g, b, live) && cs.some(c => !c.plain && hit(c.e))) return true;
  return false;
}
/** Can the run still go round again from here? */
export const left = (g: Graph, b: string, live: Live): boolean => (live.rounds?.[b] || 1) < ((g.tables.get("rounds")!.get(b) as number | undefined) ?? Infinity);
/** Passed, and its answer matched none of its conditional edges. */
export const otherwise = (g: Graph, n: string, live: Live): boolean => live.state?.[n] === "pass" && !taken(g, n, live);

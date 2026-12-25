import { asks, ev, fixed, label, mentioned, runsIn, solve, truthy, walk } from "./evaluate.ts";
import { type Token, lex, parser } from "./parse.ts";
import { type Condition, type Does, type Expr, type Filter, type Graph, type Tasks, type Value, isState, kids, name, setOf } from "./types.ts";

/** The same expression, with each one directly inside it changed. */
function within(e: Expr, f: (x: Expr) => Expr): Expr {
  switch (e.op) {
    case "?": case "name": case "else": return e;
    case "set": return { ...e, items: e.items.map(f) };
    case "not": return { ...e, a: f(e.a), keep: f(e.keep) as Filter };
    case "any": return { ...e, a: f(e.a), items: e.items.map(f) as Filter[] };
    case "in": return { ...e, a: f(e.a), by: f(e.by) };
    case "&": case "-": case "same": return { ...e, a: f(e.a), b: f(e.b) };
    default: return { ...e, a: f(e.a) } as Expr;
  }
}

/** Reads a program. Throws an error that starts with the line number. */
export function load(src: string): Graph {
  const toks = lex(src), lines: Token[][] = []; let depth = 0;
  toks.forEach((k, i) => {
    const prev = toks[i - 1]?.t;
    if (!i || k.fresh && depth <= 0 && k.t !== ">>" && prev !== ">>" && prev !== "=") lines.push([]);
    if ("{[".includes(k.t)) depth++; if ("}]".includes(k.t)) depth--;
    lines.at(-1)!.push(k);
  });
  const g: Graph = { tasks: [], names: new Map(), groups: new Map(), rules: [], does: new Map(), tables: new Map([["rounds", new Map()]]), next: new Map(), prev: new Map(), edges: [], when: new Map(), back: new Map() };
  const on = <T>(line: number, f: () => T): T => { try { return f(); } catch (x) { const m = (x as Error).message; throw Error(/^Line/.test(m) ? m : `Line ${line}: ${m}`); } };
  const chains: { line: number; parts: Expr[] }[] = [], sets: { line: number; to: Expr; table: string; v: Value }[] = [], does: { line: number; n: string; how: Does; e?: Expr }[] = [];
  const strip = (e: Expr): Expr => {                             // just the tasks a part names, without its conditions
    switch (e.op) {
      case "else": return name(e.v);
      case "at": return setOf([]);
      case "name": return isState(e.v) ? setOf([]) : e;
      case "set": return { op: "set", items: e.items.map(strip) };
      case "&": case "-": case "same": return e.op !== "same" && fixed(g, e) ? e : { op: "set", items: [strip(e.a), strip(e.b)] };
      case "next": case "prev": case "?": throw Error("the left of >> must name its tasks, without . : or ?");
      default: return strip(e.a);
    }
  };
  for (const ts of lines) on(ts[0].line, () => {
    const P = parser(ts), first = P.expr(), line = ts[0].line;
    const chain = (head: Expr) => { const parts = [head]; while (P.eat(">>")) parts.push(P.expr()); P.end(); chains.push({ line, parts }); return parts; };
    if (P.eat("=")) {
      if (first.op === "look") {
        if (first.path.length > 1) throw Error("a value you set has a plain name, without dots");
        if (["state", "result", "retries", "fails"].includes(first.path[0])) throw Error(first.path[0] === "retries" ? "a retry is a loop: a[fail] >> a, with a[rounds] = 3" : "to skip a task and use an answer, write a = pass, a = fail or a = word");
        const v = P.value(); P.end(); sets.push({ line, to: first.a, table: first.path[0], v }); }
      else if (first.op === "name") {
        if (isState(first.v)) throw Error(`"${first.v}" is a state, so it can't be reassigned`);
        if (g.names.has(first.v)) throw Error(`${first.v} is named twice`);
        if (P.only("num") || P.only("text")) { const cmd = P.only("text"), v = P.value(); does.push({ line, n: first.v, how: cmd ? { run: v as string } : { is: v as number } }); return; }
        const e = P.expr();
        if (e.op === "name" && !P.at(">>")) { P.end(); does.push({ line, n: first.v, how: { is: e.v }, e }); return; }
        if (P.at(">>")) { const parts = chain(e); g.groups.set(first.v, parts); g.names.set(first.v, { op: "set", items: parts.map(strip) }); }
        else { P.end(); g.names.set(first.v, e); }
      } else P.fail("= can only set name[table] or name");
    } else if (P.at(">>")) chain(first);
    else { P.end(); if (!["*", "count", "same"].includes(first.op)) throw Error("a line needs >> or =, or must be true or false, as in {a b}[running] < 2"); g.rules.push({ line, e: first, text: ts.map((k, i) => (i && k.sp ? " " : "") + k.v).join("") }); }
  });
  for (const s of sets) if (!g.tables.has(s.table)) g.tables.set(s.table, new Map());

  const own = new Set<string>();
  for (const c of chains) on(c.line, () => c.parts.forEach(e => mentioned(g, e).forEach(n => own.add(n))));
  // name = "command" says what a task does. name = word is its answer, unless name isn't a task: then it's another name for word.
  for (const d of does) on(d.line, () => {
    if (!own.has(d.n) && d.e) { if (g.names.has(d.n)) throw Error(`${d.n} is named twice`); g.names.set(d.n, d.e); return; }
    if (g.does.has(d.n)) throw Error(`${d.n} already says what to do`);
    own.add(d.n); g.does.set(d.n, d.how);
  });
  g.tasks = [...own];
  for (const n of g.names.keys()) if (own.has(n)) throw Error(`${n} is both a task and a name`);
  const plainSet = (e: Expr) => (ev(g, e, {}) as Tasks).items;
  // Where edges enter or leave a part: a named chain has a front and a back, a set is all of itself.
  const ends = (e: Expr, back: boolean): string[] => e.op === "name" && g.groups.has(e.v) ? ends(strip(back ? g.groups.get(e.v)!.at(-1)! : g.groups.get(e.v)![0]), back)
    : e.op === "name" && g.names.has(e.v) ? ends(g.names.get(e.v)!, back) : e.op === "set" ? [...new Set(e.items.flatMap(x => ends(x, back)))] : plainSet(e);
  const stateful = (e: Expr): boolean => e.op !== "at" && (e.op === "name" ? isState(e.v) || g.names.has(e.v) && stateful(g.names.get(e.v)!) : kids(e).some(stateful));
  const watch = (e: Expr, all: string[]): Expr => !stateful(e) ? e
    : e.op === "name" ? isState(e.v) ? { op: "look", a: setOf(all), path: [e.v] } : watch(g.names.get(e.v)!, all) : within(e, x => watch(x, all));
  const wired = chains.map(c => on(c.line, () => c.parts.slice(1).map((to, i) => {
    if (!fixed(g, to)) throw Error("the right of >> must be plain tasks. Put a condition on its own line, as in check[failed] >> alert");
    const plain = fixed(g, c.parts[i]), part = c.parts[i], from: Expr = plain || part.op !== "set" ? part : { op: "set", items: part.items.flatMap(x => fixed(g, x) ? ends(x, true).map((v): Expr => ({ op: "else", v })) : [x]) }, froms = plain ? ends(from, true) : [...new Set(mentioned(g, from))];
    if (!froms.length && !stateful(from) && !runsIn(from).length) throw Error("the left of >> must name at least one task");
    return { from, plain, froms, tos: ends(to, false) };
  })));

  const links = chains.flatMap((c, k) => wired[k].map(w => ({ ...w, line: c.line, late: stateful(w.from) })));
  const wire = ({ line, from, plain, froms: src, tos }: (typeof links)[number]) => on(line, () => {
    const e = plain ? setOf(src) : from;
    if (!plain) truthy(ev(g, e, {}));
    for (const b of tos) {
      if (!g.when.has(b)) g.when.set(b, []);
      g.when.get(b)!.push({ plain, e, src });
      for (const a of src) {
        const old = g.edges.find(x => x.a === a && x.b === b), text = plain ? "" : from.op === "set" ? [...new Set(from.items.filter(x => mentioned(g, x).includes(a)).map(x => label(x, false)))].join(" or ") : label(from, src.length > 1);
        if (old) { if (text) old.label = old.label ? old.label + ", " + text : text; } else g.edges.push({ a, b, label: text });
        for (const [m, x, y] of [[g.next, a, b], [g.prev, b, a]] as const) { if (!m.has(x)) m.set(x, []); if (!m.get(x)!.includes(y)) m.get(x)!.push(y); }
      }
    }
  });
  links.filter(w => !w.late).forEach(wire);
  const late = links.filter(w => w.late), apart = new Set(late.flatMap(w => w.tos.flatMap(b => [b, ...walk(g, [b], "next", true).items])));
  for (const w of late) on(w.line, () => {
    const seen = g.tasks.filter(n => !apart.has(n));
    if (!seen.length) throw Error("there are no other tasks for this to watch");
    const from = watch(w.from, seen); wire({ ...w, from, froms: [...new Set(mentioned(g, from))] });
  });
  for (const e of g.edges) if (!e.label && [...g.when.values()].flat().some(c => !c.plain && c.src.includes(e.a) && asks(g, c.e, e.a))) e.label = "otherwise";
  // On a cycle, whatever is written first goes first: an edge back to it means "go again", not "wait".
  const order = new Map(g.tasks.map((n, i) => [n, i]));
  for (const [b, conds] of g.when) {
    const after = walk(g, [b], "next", true).items, isBack = (c: Condition) => c.src.some(a => order.get(a)! >= order.get(b)! && after.includes(a));
    const back = conds.filter(isBack);
    if (back.length) { g.back.set(b, back); g.when.set(b, conds.filter(c => !isBack(c))); }
  }
  for (const s of sets) on(s.line, () => {
    if (!fixed(g, s.to)) throw Error("can only set values on tasks you name, not on a query");
    plainSet(s.to).forEach(n => g.tables.get(s.table)!.set(n, s.v));
  });
  for (const [n, e] of g.names) try { solve(g, e, {}, [n]); } catch (x) { throw Error(`In ${n}: ${(x as Error).message}`); }
  for (const r of g.rules) on(r.line, () => solve(g, r.e, {}));
  return g;
}

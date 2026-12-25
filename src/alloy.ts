import { dig, ev, hasHole, isData, kind, mentioned, solve, truthy } from "./evaluate.ts";
import { lex, parser } from "./parse.ts";
import { forward, outcome } from "./step.ts";
import { type Condition, type Expr, type Filter, type Graph, type Json, type RunRef, STATES, type State, isFilter, isState, kids, name } from "./types.ts";

/* Alloy 6 model of every possible run. Answers can be any JSON, but a graph only ever asks a few things of them, so each
   task gets one Alloy atom per kind of answer its conditions can tell apart. Order is modelled; clock time isn't. */
const RESERVED = new Set("abstract after all always and as assert before but check disj else enum eventually exactly expect extends fact for fun historically iden iff implies in Int invariant let lone modifies module no none not once one open or pred private releases run seq set sig since some steps String sum this triggered univ until var exh part Task State Answer Round edge parents state said round next pass_says fail_says last_state last_said nothing ready bad over taken settles starts same settle start_ finish obeyed never_stuck my_query graph first other_runs steps_ t u st".split(" "));
type Kind = { atom: string; v?: Json; why?: string };
type Where = { st: string; sd: string };

export function alloy(g: Graph, ask = ""): string {
  const used = new Set<string>(STATES), ids = new Map<string, string>(), fresh = (s: string) => { let id = s; while (RESERVED.has(id) || used.has(id)) id += "_"; used.add(id); return id; };
  for (const n of g.tasks) ids.set(n, fresh(/^(v|q|can|round|loop|pend|go|rule|again)_/.test(n) ? n + "_" : n));
  const id = (n: string) => ids.get(n)!, join = (xs: string[]) => xs.length ? "(" + xs.join(" + ") + ")" : "none", team = (ns: string[]) => join(ns.map(id));
  let question: Expr | null = null; if (ask.trim()) { const P = parser(lex(ask)); question = P.expr(); P.end(); solve(g, question, {}); }

  // ----- a chain of [ ] that looks only at the task itself, and the set it filters -----
  const FILTER = ["test", "look", "any", "not"], wide = (e: Expr): boolean => ["next", "prev", "?", "at", "in", "else"].includes(e.op) || e.op === "name" && g.names.has(e.v) && wide(g.names.get(e.v)!) || kids(e).some(wide);
  type Own = Exclude<Filter, { op: "in" }>;
  const local = (e: Expr): boolean => FILTER.includes(e.op) && !(e.op === "look" && kind(g, e.path) === "set" && wide(g.names.get(e.path[0])!)) && !(e.op === "not" && !local(e.keep)) && !(e.op === "any" && !e.items.every(i => !FILTER.includes(i.op) || local(i)));
  const inner = (e: Expr) => (e as Filter).a;
  const base = (e: Expr): Expr => local(e) ? base(inner(e)) : e;
  const rebase = (e: Expr, n: string): Expr => !local(e) ? name(n)
    : e.op === "not" ? { ...e, a: rebase(e.a, n), keep: rebase(e.keep, n) as Filter } : e.op === "any" ? { ...e, a: rebase(e.a, n), items: e.items.map(i => rebase(i, n) as Filter) } : { ...e, a: rebase(inner(e), n) } as Filter;
  const true1 = (e: Expr, n: string, s: State, v?: Json) => truthy(ev(g, rebase(e, n), { state: { [n]: s }, value: v === undefined ? {} : { [n]: v }, rounds: {} }));
  const data = (e: Expr): boolean => local(e) && (isData(g, e) || data(inner(e)));
  const who = (e: Expr): string[] => { try { const m = mentioned(g, base(e)); return m.length ? m : g.tasks; } catch { return g.tasks; } };
  const all = [...g.when.values(), ...g.back.values()].flat().filter(c => !c.plain).map(c => c.e).concat(g.rules.map(r => r.e), question ? [question] : []);
  const asks = new Map<string, Own>(), gather = (e: Expr): void => {
    if (local(e)) { if (data(e)) asks.set(JSON.stringify(e), e as Own); return gather(base(e)); }
    if (e.op === "name" && g.names.has(e.v)) return gather(g.names.get(e.v)!);
    kids(e).forEach(gather);
  }; all.forEach(gather);

  // ----- the kinds of answer each task can give -----
  const kinds = new Map<string, { list: Kind[]; pass: Kind[]; fail: Kind[] }>();
  for (const n of g.tasks) {
    const mine = [...asks.values()].filter(e => who(e).includes(n)), paths = new Map<string, Set<Json>>(), words = new Set<string>(), plain = new Set<Json>();
    const dive = (e: Expr): void => {
      if (e.op === "look" && kind(g, e.path) === "data") { if (e.path.length === 1) words.add(e.path[0]); const k = e.path.join("."); paths.set(k, (paths.get(k) || new Set<Json>()).add(true)); }
      if (e.op === "test" && kind(g, e.path) !== "table") { const pts = typeof e.v === "number" ? [e.v - 1, e.v, e.v + 1] : [e.v as Json]; if (e.path.length) { const k = e.path.join("."), s = paths.get(k) || new Set<Json>(); pts.forEach(p => s.add(p)); paths.set(k, s); } else pts.forEach(p => plain.add(p)); }
      if (isFilter(e)) kids(e).forEach(dive);
    }; mine.forEach(dive);
    // One word at a time, unless some condition wants two of them together: {"approve": true, "reject": true} isn't worth a warning.
    const both = new Set<string>(), together = (e: Expr): string[] => !isFilter(e) || e.op === "any" ? [] : [...(e.op === "look" && e.path.length === 1 && kind(g, e.path) === "data" ? [e.path[0]] : []), ...(e.op === "not" ? together(e.keep) : []), ...together(e.a)];
    for (const e of mine) { const w = [...new Set(together(e))]; w.forEach(x => w.forEach(y => both.add(x + " " + y))); }
    type Obj = Record<string, Json>;
    const lone = (o: Obj) => { const w = [...words].filter(x => o[x] === true); return w.every(x => w.every(y => x === y || both.has(x + " " + y))); };
    let objects: Obj[] = [{}];
    for (const [k, pts] of paths) {
      const path = k.split("."), next: Obj[] = [];
      for (const o of objects) for (const p of [undefined, ...pts]) {
        const c = structuredClone(o); if (p !== undefined) { let t: Obj = c, ok = true; for (const s of path.slice(0, -1)) { if (t[s] !== undefined && typeof t[s] !== "object") { ok = false; break; } t = (t[s] ??= {}) as Obj; } if (!ok) continue; const last = path.at(-1)!; if (t[last] !== undefined) continue; t[last] = p; }
        if (lone(c)) next.push(c);
      }
      const seen = new Map<string, Obj>(); for (const o of next) { const sig = mark(o); if (!seen.has(sig)) seen.set(sig, o); }
      objects = [...paths.keys()].at(-1) === k ? [...seen.values()] : next.slice(0, 4000);
    }
    function mark(v?: Json) { return mine.map(e => (true1(e, n, "pass", v) ? 1 : 0) + (true1(e, n, "fail", v) ? "x" : "")).join(); }
    const found = new Map<string, Kind>([[mark(undefined), { atom: "nothing", v: undefined }]]);
    for (const v of [...words, ...plain, ...objects.filter(o => Object.keys(o).length)]) { const m = mark(v); if (!found.has(m)) found.set(m, { atom: "", v }); }
    const list = [...found.values()];
    for (const k of list) if (!k.atom) {                    // named after what it satisfies
      const said = typeof k.v !== "object" ? [k.v] : [...paths.keys()].flatMap(p => { const x = dig(k.v, p.split(".")); return x === undefined ? [] : [x === true ? p : typeof x === "number" ? p + "_" + x : String(x)]; });
      k.atom = fresh((n + "_" + (said.join("_") || "other")).replace(/-(?=\d)/g, "minus").replace(/\W+/g, "_"));
      k.why = typeof k.v === "string" ? k.v : JSON.stringify(k.v);
    }
    const fixedTo = g.does.get(n), end = fixedTo && !fixedTo.run ? outcome(g, n, fixedTo.is) : null, like = (v?: Json) => found.get(mark(v)) || list[0];
    const failing = new Map<string, Kind>(); for (const k of list) { const m = mine.map(e => +true1(e, n, "fail", k.v)).join(); if (!failing.has(m)) failing.set(m, k); }
    kinds.set(n, { list, pass: end ? end.state === "pass" ? [like(end.value)] : [] : list, fail: end ? end.state === "fail" ? [like(end.value)] : [] : [...failing.values()] });
  }

  // ----- expressions; S is where to look: the run itself, or another one -----
  const NOW: Where = { st: "state", sd: "said" }, others = new Map<RunRef, Where>(); let vars = 0;
  const other = (run: RunRef): Where => { if (!others.has(run)) { const k = run === "last" ? "last" : "run_" + String(run).replace(/\W/g, "_"); others.set(run, { st: k + "_state", sd: k + "_said" }); } return others.get(run)!; };
  const pick = (e: Expr, S: Where): string[] => STATES.flatMap(s => {               // the tasks this chain keeps, state by state
    const ns = who(e), v = (n: string) => kinds.get(n)!.list;
    if (s !== "pass" && s !== "fail") { const yes = ns.filter(n => true1(e, n, s)); return yes.length ? [yes.length === g.tasks.length ? `${S.st}.${s}` : `(${team(yes)} & ${S.st}.${s})`] : []; }
    const whole = ns.filter(n => v(n).every(k => true1(e, n, s, k.v))), part = ns.filter(n => !whole.includes(n));
    const atoms = part.flatMap(n => v(n).filter(k => k.atom !== "nothing" && true1(e, n, s, k.v)).map(k => k.atom)), silent = part.filter(n => v(n).some(k => k.atom === "nothing" && true1(e, n, s, k.v)));
    const bits = [...(whole.length ? [whole.length === g.tasks.length ? "Task" : team(whole)] : []), ...(atoms.length ? [`${S.sd}.${join(atoms)}`] : []), ...(silent.length ? [`(${team(silent)} & ${S.sd}.nothing)`] : [])];
    return bits.length ? [`(${S.st}.${s} & ${join(bits)})`] : [];
  });
  function set(e: Expr, S: Where, q = ""): string {
    if (local(e)) return "(" + set(base(e), S, q) + " & " + join(pick(e, S)) + ")";
    switch (e.op) {
      case "?": return q;
      case "at": return set(e.a, other(e.run), q);
      case "else": return "(" + id(e.v) + " & (state.pass - taken))";
      case "name": return g.names.has(e.v) ? whole(g.names.get(e.v)!, S) : isState(e.v) ? `${S.st}.${e.v}` : id(e.v);
      case "set": return join(e.items.map(x => set(x, S, q)));
      case "next": return `(${set(e.a, S, q)}).${e.all ? "^" : ""}edge`;
      case "prev": return `${e.all ? "(^edge)" : "edge"}.(${set(e.a, S, q)})`;
      case "&": case "-": return `(${set(e.a, S, q)} ${e.op} ${set(e.b, S, q)})`;
      case "in": return `(${set(e.a, S, q)} & ${set(e.by, S, q)})`;
      case "look": return `(${set(e.a, S, q)} & ${set(name(e.path[0]), S, q)})`;
      case "not": return `(${set(e.a, S, q)} - ${set(e.keep, S, q)})`;
      case "any": return join(e.items.map(x => set(x, S, q)));
      default: throw Error("a true/false answer can't be used as a set");
    }
  }
  const whole = (e: Expr, S: Where): string => { if (!hasHole(e)) return set(e, S); const q = "q_" + ++vars; return `{${q}: Task | ${truth(e, S, q)}}`; };
  const truth = (e: Expr, S: Where, q = ""): string => e.op === "at" ? truth(e.a, other(e.run), q)
    : e.op === "*" ? `(${set(e.a.a, S, q)} in ${set(e.a, S, q)})`
    : e.op === "count" ? `(#${set(e.a, S, q)} ${e.c === "==" ? "=" : e.c} ${e.n})`
    : e.op === "same" ? `(${set(e.a, S, q)} = ${set(e.b, S, q)})`
    : e.op === "name" && g.names.has(e.v) && !hasHole(g.names.get(e.v)!) ? truth(g.names.get(e.v)!, S, q) : `(some ${set(e, S, q)})`;
  const top = (e: Expr, S: Where) => hasHole(e) ? `some ${whole(e, S)}` : truth(e, S);

  // ----- when things happen -----
  const limit = (b: string) => (g.tables.get("rounds")!.get(b) as number | undefined) ?? Infinity, loops = [...g.back].map(([b, cs]) => ({ b, cs, all: [...new Set([b, ...forward(g, b)])], left: limit(b) === Infinity ? "" : `not (${id(b)}.round = round_${limit(b)})` }));
  const top1 = Math.max(1, ...loops.map(l => limit(l.b)).filter(isFinite));
  const holds = (c: Condition) => c.plain ? `(${team(c.src)} in (state.pass - taken))` : truth(c.e, NOW);
  const hits: string[] = [], hit = (e: Expr, when = ""): void => { if (e.op === "at") return; if (local(e)) { if (data(e)) hits.push(when ? `{q_t: Task | ${when} and q_t in ${set(e, NOW)}}` : set(e, NOW)); return; } if (e.op === "name") { if (g.names.has(e.v)) hit(g.names.get(e.v)!, when); return; } kids(e).forEach(x => hit(x, when)); };
  for (const cs of g.when.values()) cs.forEach(c => c.plain || hit(c.e)); for (const l of loops) l.cs.forEach(c => c.plain || hit(c.e, l.left));
  const conds = g.tasks.map((n): [string, Condition[]] => [n, g.when.get(n) || []]).filter(x => x[1].length);
  const ready = conds.map(([n, cs]) => `  t = ${id(n)} implies (${cs.map(holds).join(" and ")})`);
  const bad = conds.flatMap(([n, cs]) => cs.filter(c => c.plain && c.src.length).map(c => `(t = ${id(n)} and not ${holds(c)} and some ${team(c.src)} & state.(fail + blocked))`));
  const pend = loops.map((l, i) => `pred pend_${i + 1} { ${l.left ? l.left + " and " : ""}(${l.cs.map(c => `(over[${team(c.src)}] and ${holds(c)})`).join(" or ")}) }   // back to ${l.b}`);
  const rules = g.rules.map((r, i) => `pred rule_${i + 1}[st: Task -> State] { ${top(r.e, { st: "st", sd: "said" })} }   // ${r.text}`);
  const held = rules.map((_, i) => ` and not (rule_${i + 1}[state] and not rule_${i + 1}[state ++ (t -> running)])`).join("");
  const asked = question && top(question, NOW);

  const rounds = (n: string) => Math.max(1, ...loops.filter(l => l.all.includes(n)).map(l => isFinite(limit(l.b)) ? limit(l.b) : 3)), ends = g.tasks.reduce((s, n) => s + rounds(n), 0);
  const steps = Math.min(3 * ends + 2, 2 * ends + 4 + top1 * 2), biggest = Math.max(g.tasks.length, ...(JSON.stringify([...all, ...g.names.values()]).match(/"n":(\d+)/g) || []).map(s => +s.slice(4)));
  const scope = ` for 4 but ${Math.ceil(Math.log2(biggest + 1)) + 1} Int, 1..${steps} steps`;
  const atoms = [...kinds.values()].flatMap(k => k.list).filter(k => k.atom !== "nothing"), past = [...others.values()];
  const map = (f: (n: string) => string[], field: string) => `  ${field} = ` + g.tasks.map(n => `${id(n)} -> ${join(f(n))}`).join("\n    + ");
  const quiet = "  said' = said\n  round' = round\n", chain = (list: string[][], last: string) => list.reduceRight((rest, [when, then]) => `(${when}) implies ${then} else (${rest})`, last);
  return ["// Every possible run of this graph. Open it in Alloy 6 and choose Execute > Execute All.",
    "// Any task may fail, and may give any of the answers below. Answers that match several words at once are left out, unless a condition asks for two.",
    "abstract sig State {}", `one sig ${STATES.join(", ")} extends State {}`, "",
    "// The kinds of answer the graph can tell apart, each with an example", "abstract sig Answer {}", `one sig ${["nothing", ...atoms.map(k => k.atom)].join(", ")} extends Answer {}`, ...atoms.map(k => `//   ${k.atom}: ${k.why}`), "",
    "abstract sig Round { next: lone Round }", `one sig ${Array.from({ length: top1 }, (_, i) => "round_" + (i + 1)).join(", ")} extends Round {}`, "",
    "abstract sig Task {", "  edge: set Task, parents: set Task, pass_says: set Answer, fail_says: set Answer,", ...past.map(p => `  ${p.st}: one State, ${p.sd}: one Answer,`), "  var state: one State, var said: one Answer, var round: one Round", "}", `one sig ${g.tasks.map(id).join(", ")} extends Task {}`, "",
    "fact graph {", map(n => (g.next.get(n) || []).map(id), "edge"), map(n => [...new Set((g.when.get(n) || []).flatMap(c => c.src))].map(id), "parents"),
    map(n => kinds.get(n)!.pass.map(k => k.atom), "pass_says"), map(n => kinds.get(n)!.fail.map(k => k.atom), "fail_says"),
    `  next = ${top1 > 1 ? Array.from({ length: top1 - 1 }, (_, i) => `round_${i + 1} -> round_${i + 2}`).join(" + ") : "none -> none"}`, "}",
    "fact first { all t: Task | t.state = waiting and t.said = nothing and t.round = round_1 }",
    ...(past.length ? ["// Another run can have ended any way at all", "fact other_runs {", ...past.map(p => `  all t: Task | (t.${p.st} = pass and t.${p.sd} in t.pass_says) or (t.${p.st} = fail and t.${p.sd} in t.fail_says) or (t.${p.st} in (skipped + blocked) and t.${p.sd} = nothing)`), "}"] : []), "",
    "// Tasks whose answer matched a conditional edge, so a plain >> isn't taken", `fun taken: set Task { ${join(hits)} }`,
    "pred over[ts: set Task] { no ts & state.(waiting + running) }", "pred ready[t: Task] {", ...ready, "}", `pred bad[t: Task] { ${bad.join("\n  or ") || "some none"} }`, ...pend, ...rules,
    "pred settles[t: Task] { t.state = waiting and not ready[t] and over[t.parents] }",
    `pred starts[t: Task] { t.state = waiting and ready[t]${loops.map((l, i) => ` and not (pend_${i + 1} and t in ${team(l.all)})`).join("")}${held} }`,
    `pred obeyed { ${rules.map((_, i) => `rule_${i + 1}[state]`).join(" and ") || "no none"} }`, "",
    "pred same {\n  state' = state\n" + quiet + "}",
    "pred settle {\n" + quiet + "  all t: Task | (settles[t] and bad[t]) implies t.state' = blocked else (settles[t] implies t.state' = skipped else t.state' = t.state)\n}",
    ...loops.map((l, i) => `pred again_${i + 1} {\n  all t: ${team(l.all)} | t.state' = waiting and t.said' = nothing\n  all t: Task - ${team(l.all)} | t.state' = t.state and t.said' = t.said\n  ${l.left ? `${id(l.b)}.round' = ${id(l.b)}.round.next` : `${id(l.b)}.round' = ${id(l.b)}.round`}\n  (all t: Task - ${id(l.b)} | t.round' = t.round)\n}`),
    rules.length ? "pred start_ {\n" + quiet + "  some t: Task | starts[t] and t.state' = running and (all u: Task - t | u.state' = u.state)\n}" : "pred start_ {\n" + quiet + "  all t: Task | starts[t] implies t.state' = running else t.state' = t.state\n}",
    "pred finish {\n  round' = round\n  some t: state.running | ((t.state' = pass and t.said' in t.pass_says) or (t.state' = fail and t.said' in t.fail_says)) and (all u: Task - t | u.state' = u.state and u.said' = u.said)\n}",
    "fact steps_ { always (" + chain([["not obeyed", "same"], ["some t: Task | settles[t]", "settle"], ...loops.map((l, i) => [`pend_${i + 1} and no ${team(l.all)} & state.running`, `again_${i + 1}`]), ["some t: Task | starts[t]", "start_"], ["some state.running", "finish"]], "same") + ") }",
    ...(asked ? ["", "// Can this ever be true?  " + ask.trim().replace(/\s+/g, " "), `run my_query { eventually ${asked} }${scope}`] : []),
    "", "// Every run comes to an end, with nothing left waiting", `check never_stuck { eventually (over[Task]${rules.length ? " or not obeyed" : ""}) }${scope}`,
    ...g.rules.flatMap((r, i) => ["", "// Always true?  " + r.text, `check keeps_rule_${i + 1} { always rule_${i + 1}[state] }${scope}`]),
    "", '// Can each task ever start? "No instance" means it never can', ...g.tasks.map(n => `run can_${n} { eventually ${id(n)}.state = running }${scope}`), ""].join("\n");
}

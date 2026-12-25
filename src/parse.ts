import { type Compare, type Expr, type Filter, type Value, isFilter } from "./types.ts";

// Stands for "whatever this bracket is attached to" until the bracket is complete.
const HERE: Expr = { op: "?" };

const HINT: Record<string, string> = { "+": "use {a b} to join sets", ">>": "use | for edges", "||": "for or, use { } as in a[{x y}]", "(": "group with { } instead", ")": "group with { } instead", "->": "use | for edges", "=>": "use | for edges", "^": "use : for the whole chain, as in a: or :a" };
export interface Token { t: string; v: string; line: number; fresh: boolean; sp: boolean }

export function lex(src: string, line = 1): Token[] {
  const out: Token[] = []; let i = 0, fresh = true, sp = true;
  while (i < src.length) {
    const s = src.slice(i); let m: RegExpExecArray | null;
    if ((m = /^\n/.exec(s))) { line++; fresh = sp = true; }
    else if ((m = /^(\s+?|\/\/[^\n]*)/.exec(s))) sp = true;
    else {
      const bad = /^(->|=>|>>|\|\||[+()^])/.exec(s);
      m = /^[A-Za-z_]\w*/.exec(s) || /^\d+(\.\d+)?/.exec(s) || /^"(?:[^"\\\n]|\\.)*"/.exec(s) || /^(==|[|=<>{}\[\].:*&?!@-])/.exec(s);
      if (bad || !m) throw Error(`Line ${line}: ${bad ? HINT[bad[0]] : `unexpected ${s[0]}`}`);
      const v = m[0], t = /^[A-Za-z_]/.test(v) ? "name" : /^\d/.test(v) ? "num" : v[0] === '"' ? "text" : v;
      out.push({ t, v, line, fresh, sp }); fresh = sp = false;
    }
    i += m[0].length;
  }
  return out;
}

export function parser(toks: Token[]) {
  let p = 0;
  const at = (...ts: string[]) => !!toks[p] && ts.includes(toks[p].t);
  const eat = (t: string): Token | null => at(t) ? toks[p++] : null;
  const fail = (msg: string): never => { throw Error(toks[p] ? `at "${toks[p].v}", ${msg}` : `at the end, ${msg}`); };
  const want = (t: string, what?: string): Token => eat(t) || fail(`expected ${what || t}`);
  const value = (): Value => {
    if (eat("{")) { const xs: Value[] = []; while (toks[p] && !at("}")) xs.push(value()); want("}"); return xs.flat() as Value; }
    const k = eat("num") || eat("text") || eat("name") || fail("expected a number, a word or \"text\"");
    return k.t === "num" ? +k.v : k.t === "text" ? k.v.slice(1, -1).replace(/\\(.)/g, "$1") : k.v;
  };
  const bracket = (a: Expr): Expr => { const e = tests(a); if (at("|")) fail("for or, use { } as in a[{x y}]"); want("]"); return e; };
  // [x & y] is [x][y]. "fail" goes first, so [fail & reason == x] and [reason == x & fail] agree.
  const put = (e: Filter, a: Expr): Filter => {              // the same filter, on something else
    const base = e.a === HERE ? a : put(e.a as Filter, a);
    return e.op === "not" ? { ...e, a: base, keep: put(e.keep, a) } : e.op === "any" ? { ...e, a: base, items: e.items.map(x => put(x, a)) } : { ...e, a: base };
  };
  const tests = (a: Expr): Filter => {
    const all = [test(HERE)]; while (eat("&")) all.push(test(HERE));
    const fails = (e: Filter) => e.op === "look" && e.path.length === 1 && e.path[0] === "fail";
    return [...all.filter(fails), ...all.filter(e => !fails(e))].reduce<Expr>((a, e) => put(e, a), a) as Filter;
  };
  const compare = (a: Expr, path: string[]): Filter => { const c = toks[p++].t as Compare; if (at("=")) fail(`there is no ${c}=. For "80 or more", write [!x < 80]`); return { op: "test", a, path, c, v: value() }; };
  const test = (a: Expr): Filter => {
    if (eat("!")) { if (at("!")) fail("one ! is enough"); return { op: "not", a, keep: test(a) }; }
    if (eat("{")) { const items: Filter[] = []; while (toks[p] && !at("}")) items.push(tests(a)); want("}"); return { op: "any", a, items }; }
    if (at("==", ">", "<")) return compare(a, []);
    if (at("num", "text")) return { op: "test", a, path: [], c: "==", v: value() };
    if (at("name")) {
      const from = p, path = [toks[p++].v];
      while (at(".") && !toks[p].sp && toks[p + 1]?.t === "name" && !toks[p + 1].sp) { p++; path.push(toks[p++].v); }
      if (at("=")) fail("use == to test. To set a value, write task[name] = value on its own line");
      if (at("==", ">", "<")) return compare(a, path);
      if (!at(".", ":", "-", "[")) return { op: "look", a, path };
      p = from;
    }
    return { op: "in", a, by: sum() };
  };
  const front = (): Expr => {
    if (eat(":")) return { op: "prev", all: true, a: front() };
    if (eat(".")) return { op: "prev", a: front() };
    if (eat("?")) return { op: "?" };
    if (at("name")) return { op: "name", v: toks[p++].v };
    if (eat("{")) {
      const items: Expr[] = [];
      while (toks[p] && !at("}")) items.push(sum());
      want("}"); return { op: "set", items };
    }
    return fail(at("!") ? "! goes just inside [ ], as in a[!pass]" : at("num") ? "numbers go after ==, > or <" : "expected a task or a set");
  };
  const item = (): Expr => {
    let a: Expr = front();
    for (;;) {
      if (at(".", ":") && !toks[p].sp) {
        const all = toks[p++].t === ":";
        if (at("name", "{", "?") && !toks[p].sp) fail(all ? "a chain points one way: use a: or :a" : "a dot points one way: use a. or .a");
        a = { op: "next", all, a };
      } else if (at("[")) { p++; a = bracket(a); }
      else if (at("@")) {
        p++; const k = eat("name") || eat("num") || eat("text") || fail("say which run: @last, @12 or @\"2026-12-20\"");
        if (k.t === "name" && k.v !== "last") throw Error(`@${k.v} isn't a run. Use @last, @12 or @"2026-12-20"`);
        a = { op: "at", a, run: k.t === "num" ? +k.v : k.t === "text" ? k.v.slice(1, -1) : "last" };
      }
      else return a;
    }
  };
  const sum = (): Expr => { let a = item(); while (at("&", "-")) { const op = toks[p++].t as "&" | "-"; a = { op, a, b: item() }; } return a; };
  const expr = (): Expr => {
    if (eat("*")) {
      const a = item();
      if (a.op === "at") return { ...a, a: star(a.a) };
      return star(a);
    }
    return rest();
  };
  const star = (a: Expr): Expr => {
    if (!isFilter(a)) return fail("* needs a filter, as in *{a b}[pass]");
    return { op: "*", a };
  };
  const rest = (): Expr => {
    const a = sum();
    if (!at("==", ">", "<")) return a;
    const c = toks[p++].t as Compare;
    if (at("num")) return { op: "count", c, a, n: +toks[p++].v };
    if (c !== "==") fail("expected a number");
    return { op: "same", a, b: sum() };
  };
  const end = () => { if (toks[p]) fail(at("=") ? "= can only set name[table] or name, on its own line" : at("|") ? "edges can't go inside an expression" : "didn't expect this here"); };
  const only = (...ts: string[]) => at(...ts) && !toks[p + 1];
  return { at, eat, fail, value, expr, end, only };
}


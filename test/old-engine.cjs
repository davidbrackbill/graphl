/* A small language for graphs of tasks.

     line    =  chain | assign | rule
     chain   =  expr | expr | ...          a | b means b starts once a passes
     assign  =  task = "command" | task = pass, fail, a word or a number
             |  name = expr | name = chain | task[name] = value
     rule    =  a true/false expr on its own line; it holds for the whole run
     a | b is also "otherwise": if a's answer matched one of its conditional edges, it takes that one instead.
     a[pass] | b is taken on every pass.
     expr    =  { }  .  :  [ ]  *  &  -  ==  >  <  ?
     [ ]     =  a state, a word, a number, > 3, field, field == x, a.b < 3, !test, test & test, {test test}

   A state on the left of | means any task in it: fail | alert is "if anything fails". It watches every task
   except its own target, what follows that, and the targets of other lines like it.

   x@last asks x of the run before, x@12 of run 12, x@"2026-12-20" of the run for that day.
   Before the first run, it's as if everything had passed.

   A task ends with pass or fail, and may hand back a value: a word, a number or JSON.
   live = {state, value, rounds}, each by task name, and at(run) for the live of another run. */
const Graph = (() => {
  const STATES = ["waiting", "running", "pass", "fail", "skipped", "blocked"];
  const tasks = xs => ({ kind: "tasks", items: [...new Set(xs)] });
  const values = xs => ({ kind: "values", items: [...new Set(xs)] });

  // ---------- read ----------
  const HINT = { "+": "use {a b} to join sets", ">>": "use | for edges", "||": "for or, use { } as in a[{x y}]", "(": "group with { } instead", ")": "group with { } instead", "->": "use | for edges", "=>": "use | for edges", "^": "use : for the whole chain, as in a: or :a" };
  function lex(src) {
    const out = []; let i = 0, line = 1, fresh = true, sp = true;
    while (i < src.length) {
      const s = src.slice(i); let m;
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

  function parser(toks) {
    let p = 0;
    const at = (...ts) => toks[p] && ts.includes(toks[p].t);
    const eat = t => at(t) ? toks[p++] : null;
    const fail = msg => { throw Error(toks[p] ? `at "${toks[p].v}", ${msg}` : `at the end, ${msg}`); };
    const want = (t, what) => eat(t) || fail(`expected ${what || t}`);
    const value = () => {
      if (eat("{")) { const xs = []; while (toks[p] && !at("}")) xs.push(value()); want("}"); return xs.flat(); }
      const k = eat("num") || eat("text") || eat("name") || fail("expected a number, a word or \"text\"");
      return k.t === "num" ? +k.v : k.t === "text" ? k.v.slice(1, -1).replace(/\\(.)/g, "$1") : k.v;
    };
    const bracket = a => { const e = tests(a); if (at("|")) fail("for or, use { } as in a[{x y}]"); want("]"); return e; };
    // [x & y] is [x][y]. "fail" goes first, so [fail & reason == x] and [reason == x & fail] agree.
    const put = (e, a) => e === null ? a : Array.isArray(e) ? e.map(x => put(x, a)) : { ...e, a: put(e.a, a), ...(e.keep ? { keep: put(e.keep, a) } : {}), ...(e.op === "any" ? { items: put(e.items, a) } : {}) };
    const tests = a => {
      const all = [test(null)]; while (eat("&")) all.push(test(null));
      const fails = e => e.op === "look" && e.path.length === 1 && e.path[0] === "fail";
      return [...all.filter(fails), ...all.filter(e => !fails(e))].reduce((a, e) => put(e, a), a);
    };
    const compare = (a, path) => { const c = toks[p++].t; if (at("=")) fail(`there is no ${c}=. For "80 or more", write [!x < 80]`); return { op: "test", a, path, c, v: value() }; };
    const test = a => {
      if (eat("!")) { if (at("!")) fail("one ! is enough"); return { op: "not", a, keep: test(a) }; }
      if (eat("{")) { const items = []; while (toks[p] && !at("}")) items.push(tests(a)); want("}"); return { op: "any", a, items }; }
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
    const front = () => {
      if (eat(":")) return { op: "prev", all: true, a: front() };
      if (eat(".")) return { op: "prev", a: front() };
      if (eat("?")) return { op: "?" };
      if (at("name")) return { op: "name", v: toks[p++].v };
      if (eat("{")) {
        const items = [];
        while (toks[p] && !at("}")) items.push(sum());
        want("}"); return { op: "set", items };
      }
      return fail(at("!") ? "! goes just inside [ ], as in a[!ok]" : at("num") ? "numbers go after ==, > or <" : "expected a task or a set");
    };
    const item = () => {
      let a = front();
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
    const sum = () => { let a = item(); while (at("&", "-")) { const op = toks[p++].t; a = { op, a, b: item() }; } return a; };
    const expr = () => {
      if (eat("*")) {
        const a = item();
        if (a.op === "at") return { ...a, a: star(a.a) };
        return star(a);
      }
      return rest();
    };
    const star = a => {
        if (!["test", "look", "in", "not", "any"].includes(a.op)) fail("* needs a filter, as in *{a b}[ok]");
        return { op: "*", a };
    };
    const rest = () => {
      const a = sum();
      if (!at("==", ">", "<")) return a;
      const c = toks[p++].t;
      if (at("num")) return { op: "count", c, a, n: +toks[p++].v };
      if (c !== "==") fail("expected a number");
      return { op: "same", a, b: sum() };
    };
    const end = () => { if (toks[p]) fail(at("=") ? "= can only set name[table] or name, on its own line" : at("|") ? "edges can't go inside an expression" : "didn't expect this here"); };
    const only = (...ts) => at(...ts) && !toks[p + 1];
    return { at, eat, fail, value, expr, end, only };
  }

  // ---------- evaluate ----------
  const truthy = v => typeof v === "boolean" ? v : v.items.length > 0;
  const hasHole = e => !!e && typeof e === "object" && (e.op === "?" || Object.values(e).some(x => Array.isArray(x) ? x.some(hasHole) : hasHole(x)));
  const walk = (g, items, dir, all) => {
    const seen = new Set(), todo = [...items];
    while (todo.length) for (const n of g[dir].get(todo.pop()) || []) if (!seen.has(n)) { seen.add(n); if (all) todo.push(n); }
    return tasks(g.tasks.filter(t => seen.has(t)));
  };
  // A name in [ ] is a state, then a named set, then a value the graph sets, then the task's own output.
  const kind = (g, path) => path.length === 1 && (STATES.includes(path[0]) ? "state" : g.names.has(path[0]) ? "set" : g.tables.has(path[0]) ? "table" : 0) || "data";
  const isData = (g, e) => e.op === "test" ? kind(g, e.path) !== "table" : e.op === "look" ? kind(g, e.path) === "data" : e.op === "any" ? e.items.some(x => isData(g, x)) : e.op === "not" && isData(g, e.keep);
  // A test reads the answers of tasks that passed, or of those that failed when the bracket also says fail.
  const side = (g, e) => { for (let x = e.a; x; x = x.a) if (x.op === "look" && kind(g, x.path) === "state" && x.path[0] === "fail") return "fail"; return "pass"; };
  const dig = (v, path) => path.reduce((v, k) => v && typeof v === "object" && Object.hasOwn(v, k) ? v[k] : undefined, v);
  const isTable = (g, n) => g.tables.has(n);

  function solve(g, e, live, busy = []) {           // answer an expression, solving for ? if it has one
    return hasHole(e) ? tasks(g.tasks.filter(t => truthy(ev(g, e, live, t, busy)))) : ev(g, e, live, null, busy);
  }
  const elsewhere = (g, live, run) => live.at?.(run) || { state: Object.fromEntries(g.tasks.map(n => [n, "pass"])), value: {}, rounds: {} };
  const runsIn = e => !e || typeof e !== "object" ? [] : Array.isArray(e) ? e.flatMap(runsIn) : e.op === "at" ? [e.run] : Object.values(e).flatMap(runsIn);
  function ev(g, e, live, hole, busy) {
    const go = x => ev(g, x, live, hole, busy);
    const set = x => {
      const v = go(x);
      if (typeof v === "boolean") throw Error("a true/false answer can't be used as a set");
      if (v.kind === "values") throw Error("looked-up values can't be used as tasks. To compare one, write task[table == value]");
      return v.items;
    };
    switch (e.op) {
      case "?": return tasks([hole]);
      case "at": return ev(g, e.a, elsewhere(g, live, e.run), hole, busy);
      case "name": {
        if (g.names.has(e.v)) {
          if (busy.includes(e.v)) throw Error(`${e.v} is defined in terms of itself`);
          return solve(g, g.names.get(e.v), live, [...busy, e.v]);
        }
        if (STATES.includes(e.v)) return tasks(g.tasks.filter(t => (live.state?.[t] ?? "waiting") === e.v));
        if (g.tasks.includes(e.v)) return tasks([e.v]);
        throw Error(isTable(g, e.v) ? `"${e.v}" is a table; use it as task[${e.v}]` : `there is no task or name "${e.v}"`);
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
        if (k === "table") return values(from.flatMap(x => g.tables.get(name).get(x) ?? []));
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
        const get = x => own ? g.tables.get(e.path[0]).get(x) : live.state?.[x] === side(g, e) ? dig(live.value?.[x], e.path) : undefined;
        const fits = v => e.c === "==" ? String(v) === String(e.v) : typeof v === "number" && typeof e.v === "number" && (e.c === ">" ? v > e.v : v < e.v);
        return tasks(set(e.a).filter(x => [get(x) ?? []].flat().some(fits)));
      }
      case "*": {
        const kept = go(e.a);
        if (kept.kind === "values") throw Error("* needs a test, not a lookup");
        return kept.items.length === set(e.a.a).length;
      }
      case "count": { const v = go(e.a), n = v.items?.length; if (n === undefined) throw Error("can only count a set"); return e.c === "==" ? n === e.n : e.c === ">" ? n > e.n : n < e.n; }
      case "same": { const a = set(e.a), b = set(e.b); return a.length === b.length && a.every(x => b.includes(x)); }
    }
  }

  // ---------- load a program ----------
  const fixed = (g, e, busy = []) =>                 // names its tasks outright: no states, filters or dots
    e.op === "name" ? (g.names.has(e.v) ? !busy.includes(e.v) && fixed(g, g.names.get(e.v), [...busy, e.v]) : !STATES.includes(e.v))
      : e.op === "set" ? e.items.every(x => fixed(g, x, busy)) : e.op === "&" || e.op === "-" ? fixed(g, e.a, busy) && fixed(g, e.b, busy) : false;
  const mentioned = (g, e, busy = []) => {           // the tasks a condition names
    switch (e.op) {
      case "name": return g.names.has(e.v) ? (busy.includes(e.v) ? [] : mentioned(g, g.names.get(e.v), [...busy, e.v])) : STATES.includes(e.v) ? [] : [e.v];
      case "else": return [e.v];
      case "at": return [];
      case "set": return e.items.flatMap(x => mentioned(g, x, busy));
      case "next": case "prev": case "?": throw Error("the left of | must name its tasks, without . : or ?");
      case "&": case "-": case "same": return [...mentioned(g, e.a, busy), ...mentioned(g, e.b, busy)];
      default: return mentioned(g, e.a, busy);
    }
  };
  const label = (e, many) => {
    if (e.op === "at") return label(e.a, many) + (e.run === "last" ? " last run" : ` in run ${e.run}`);
    if (e.op === "*") return (many ? "all " : "") + label(e.a, false);
    if (e.op === "count") return label(e.a, false) + ` ${e.c} ${e.n}`;
    const t = e => e.op === "else" ? "otherwise" : e.op === "not" ? "not " + t(e.keep) : e.op === "any" ? e.items.map(t).join(" or ") : e.op === "look" ? e.path.join(".")
      : e.op === "test" ? (e.c === "==" ? String(e.v) : `${e.path.join(".")} ${e.c} ${e.v}`.trim()) : "if";
    const more = ["test", "look", "not", "any"].includes(e.a?.op) ? label(e.a, false) + " & " : "";
    return (many ? "any " : "") + more + t(e);
  };

  // Does a condition look at this task's answer, rather than just whether it passed?
  const asks = (g, e, n) => !!e && typeof e === "object" && e.op !== "at" && (Array.isArray(e) ? e.some(x => asks(g, x, n)) : e.op === "name" && g.names.has(e.v) ? asks(g, g.names.get(e.v), n)
    : ["test", "look", "any", "not"].includes(e.op) && isData(g, e) && side(g, e) === "pass" && mentioned(g, e).includes(n) || Object.values(e).some(x => asks(g, x, n)));
  function load(src) {
    const toks = lex(src), lines = []; let depth = 0;
    toks.forEach((k, i) => {
      const prev = toks[i - 1]?.t;
      if (!i || k.fresh && depth <= 0 && k.t !== "|" && prev !== "|" && prev !== "=") lines.push([]);
      if ("{[".includes(k.t)) depth++; if ("}]".includes(k.t)) depth--;
      lines.at(-1).push(k);
    });
    const g = { tasks: [], names: new Map(), groups: new Map(), rules: [], does: new Map(), tables: new Map([["rounds", new Map()]]), next: new Map(), prev: new Map(), edges: [], when: new Map(), back: new Map() };
    const on = (line, f) => { try { return f(); } catch (x) { throw Error(/^Line/.test(x.message) ? x.message : `Line ${line}: ${x.message}`); } };
    const chains = [], sets = [], does = [], nm = v => ({ op: "name", v }), setOf = xs => ({ op: "set", items: xs.map(nm) });
    const strip = e => {                             // just the tasks a part names, without its conditions
      switch (e.op) {
        case "else": return nm(e.v);
        case "at": return setOf([]);
        case "name": return STATES.includes(e.v) ? setOf([]) : e;
        case "set": return { op: "set", items: e.items.map(strip) };
        case "&": case "-": case "same": return e.op !== "same" && fixed(g, e) ? e : { op: "set", items: [strip(e.a), strip(e.b)] };
        case "next": case "prev": case "?": throw Error("the left of | must name its tasks, without . : or ?");
        default: return strip(e.a);
      }
    };
    for (const ts of lines) on(ts[0].line, () => {
      const P = parser(ts), first = P.expr(), line = ts[0].line;
      const chain = head => { const parts = [head]; while (P.eat("|")) parts.push(P.expr()); P.end(); chains.push({ line, parts }); return parts; };
      if (P.eat("=")) {
        if (first.op === "look") {
          if (first.path.length > 1) throw Error("a value you set has a plain name, without dots");
          if (["state", "result", "retries", "fails"].includes(first.path[0])) throw Error(first.path[0] === "retries" ? "a retry is a loop: a[fail] | a, with a[rounds] = 3" : "to skip a task and use an answer, write a = pass, a = fail or a = word");
          const v = P.value(); P.end(); sets.push({ line, to: first.a, table: first.path[0], v }); }
        else if (first.op === "name") {
          if (STATES.includes(first.v)) throw Error(`"${first.v}" is a state, so it can't be reassigned`);
          if (g.names.has(first.v)) throw Error(`${first.v} is named twice`);
          if (P.only("num") || P.only("text")) { const cmd = P.only("text"), v = P.value(); does.push({ line, n: first.v, how: cmd ? { run: v } : { is: v } }); return; }
          const e = P.expr();
          if (e.op === "name" && !P.at("|")) { P.end(); does.push({ line, n: first.v, how: { is: e.v }, e }); return; }
          if (P.at("|")) { const parts = chain(e); g.groups.set(first.v, parts); g.names.set(first.v, { op: "set", items: parts.map(strip) }); }
          else { P.end(); g.names.set(first.v, e); }
        } else P.fail("= can only set name[table] or name");
      } else if (P.at("|")) chain(first);
      else { P.end(); if (!["*", "count", "same"].includes(first.op)) throw Error("a line needs | or =, or must be true or false, as in {a b}[running] < 2"); g.rules.push({ line, e: first, text: ts.map((k, i) => (i && k.sp ? " " : "") + k.v).join("") }); }
    });
    for (const s of sets) if (!g.tables.has(s.table)) g.tables.set(s.table, new Map());

    const own = new Set();
    for (const c of chains) on(c.line, () => c.parts.forEach(e => mentioned(g, e).forEach(n => own.add(n))));
    // name = "command" says what a task does. name = word is its answer, unless name isn't a task: then it's another name for word.
    for (const d of does) on(d.line, () => {
      if (!own.has(d.n) && d.e) { if (g.names.has(d.n)) throw Error(`${d.n} is named twice`); g.names.set(d.n, d.e); return; }
      if (g.does.has(d.n)) throw Error(`${d.n} already says what to do`);
      own.add(d.n); g.does.set(d.n, d.how);
    });
    g.tasks = [...own];
    for (const n of g.names.keys()) if (own.has(n)) throw Error(`${n} is both a task and a name`);
    const plainSet = e => ev(g, e, {}, null, []).items;
    // Where edges enter or leave a part: a named chain has a front and a back, a set is all of itself.
    const ends = (e, back) => e.op === "name" && g.groups.has(e.v) ? ends(strip(back ? g.groups.get(e.v).at(-1) : g.groups.get(e.v)[0]), back)
      : e.op === "name" && g.names.has(e.v) ? ends(g.names.get(e.v), back) : e.op === "set" ? [...new Set(e.items.flatMap(x => ends(x, back)))] : plainSet(e);
    const stateful = e => !!e && typeof e === "object" && e.op !== "at" && (Array.isArray(e) ? e.some(stateful) : e.op === "name" ? STATES.includes(e.v) || g.names.has(e.v) && stateful(g.names.get(e.v)) : Object.values(e).some(stateful));
    const watch = (e, all) => Array.isArray(e) ? e.map(x => watch(x, all)) : !stateful(e) ? e
      : e.op === "name" ? STATES.includes(e.v) ? { op: "look", a: setOf(all), path: [e.v] } : watch(g.names.get(e.v), all) : Object.fromEntries(Object.entries(e).map(([k, v]) => [k, v && typeof v === "object" ? watch(v, all) : v]));
    const wired = chains.map(c => on(c.line, () => c.parts.slice(1).map((to, i) => {
      if (!fixed(g, to)) throw Error("the right of | must be plain tasks. Put a condition on its own line, as in check[failed] | alert");
      const plain = fixed(g, c.parts[i]), from = plain || c.parts[i].op !== "set" ? c.parts[i] : { op: "set", items: c.parts[i].items.flatMap(x => fixed(g, x) ? ends(x, true).map(v => ({ op: "else", v })) : [x]) }, froms = plain ? ends(from, true) : [...new Set(mentioned(g, from))];
      if (!froms.length && !stateful(from) && !runsIn(from).length) throw Error("the left of | must name at least one task");
      return { from, plain, froms, tos: ends(to, false) };
    })));

    const links = chains.flatMap((c, k) => wired[k].map(w => ({ ...w, line: c.line, late: stateful(w.from) })));
    const wire = ({ line, from, plain, froms: src, tos }) => on(line, () => {
      const e = plain ? setOf(src) : from;
      if (!plain) truthy(ev(g, e, {}, null, []));
      for (const b of tos) {
        if (!g.when.has(b)) g.when.set(b, []);
        g.when.get(b).push({ plain, e, src });
        for (const a of src) {
          const old = g.edges.find(x => x.a === a && x.b === b), text = plain ? "" : from.op === "set" ? [...new Set(from.items.filter(x => mentioned(g, x).includes(a)).map(x => label(x, false)))].join(" or ") : label(from, src.length > 1);
          if (old) { if (text) old.label = old.label ? old.label + ", " + text : text; } else g.edges.push({ a, b, label: text });
          for (const [m, x, y] of [[g.next, a, b], [g.prev, b, a]]) { if (!m.has(x)) m.set(x, []); if (!m.get(x).includes(y)) m.get(x).push(y); }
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
      const after = walk(g, [b], "next", true).items, isBack = c => c.src.some(a => order.get(a) >= order.get(b) && after.includes(a));
      const back = conds.filter(isBack);
      if (back.length) { g.back.set(b, back); g.when.set(b, conds.filter(c => !isBack(c))); }
    }
    for (const s of sets) on(s.line, () => {
      if (!fixed(g, s.to)) throw Error("can only set values on tasks you name, not on a query");
      plainSet(s.to).forEach(n => g.tables.get(s.table).set(n, s.v));
    });
    for (const [n, e] of g.names) try { solve(g, e, {}, [n]); } catch (x) { throw Error(`In ${n}: ${x.message}`); }
    for (const r of g.rules) on(r.line, () => solve(g, r.e, {}));
    return g;
  }
  const obeys = (g, r, live) => truthy(solve(g, r.e, live));
  const broken = (g, live) => g.rules.filter(r => !obeys(g, r, live));

  function query(g, src, live = {}) {
    const toks = lex(src);
    if (!toks.length) throw Error("Nothing to answer yet");
    const P = parser(toks), tidy = f => { try { return f(); } catch (x) { throw Error(x.message[0].toUpperCase() + x.message.slice(1)); } };
    return tidy(() => {
      const e = P.expr(); P.end();
      const ask = solve(g, e, live); let look = e, from = live;
      if (e.op === "at") { look = e.a; from = elsewhere(g, live, e.run); }
      if (ask.kind === "tasks") {                         // the answers too: the part asked about, or all of it
        const path = ["look", "test"].includes(look.op) && isData(g, look) ? look.path : [];
        ask.shows = Object.fromEntries(ask.items.map(n => [n, { state: from.state?.[n] ?? "waiting", value: dig(from.value?.[n], path) ?? from.value?.[n] }]));
        ask.path = path;
      }
      return ask;
    });
  }

  // Everything after a task, without going round a loop.
  const forward = (g, b) => {
    const seen = new Set(), todo = [b];
    while (todo.length) { const a = todo.pop(); for (const n of g.next.get(a) || []) if (!seen.has(n) && n !== b && (g.when.get(n) || []).some(c => c.src.includes(a))) { seen.add(n); todo.push(n); } }
    return [...seen];
  };
  // What the graph says should happen next to the tasks still waiting.
  function step(g, live) {
    const out = { start: [], skipped: [], blocked: [], held: [], again: [], waits: [] }, st = n => live.state?.[n] ?? "waiting";
    for (const n of g.tasks) {
      if (st(n) !== "waiting") continue;
      const conds = g.when.get(n) || [];
      const no = conds.filter(c => !(c.plain ? c.src.every(s => otherwise(g, s, live)) : truthy(ev(g, c.e, live, null, []))));
      if (!no.length) out.start.push(n);
      else if (conds.every(c => c.src.every(s => !["waiting", "running"].includes(st(s)))))
        if (no.some(c => runsIn(c.e).some(r => elsewhere(g, live, r).going))) out.waits.push(n);      // that run could still make it true
        else out[no.some(c => c.plain && c.src.some(s => ["fail", "blocked"].includes(st(s)))) ? "blocked" : "skipped"].push(n);
    }
    // Go again: once a backward edge is true, reset its target and all that follows, up to task[rounds] rounds.
    if (g.back.size) {
      if (out.skipped.length || out.blocked.length) out.start = [];
      const over = n => !["waiting", "running"].includes(st(n));
      for (const [b, conds] of g.back) {
        if (!conds.some(c => c.src.every(over) && (c.plain ? c.src.every(a => otherwise(g, a, live)) : truthy(ev(g, c.e, live, null, []))))) continue;
        if (!left(g, b, live)) continue;
        const all = [...new Set([b, ...forward(g, b)])];
        out.start = out.start.filter(n => !all.includes(n));
        if (!all.some(n => st(n) === "running")) out.again.push({ to: b, tasks: all });
      }
    }
    // Hold back any start that would turn a true rule false.
    const now = { ...live, state: { ...live.state } };
    out.start = out.start.filter(n => {
      const then = { ...now, state: { ...now.state, [n]: "running" } };
      if (g.rules.some(r => obeys(g, r, now) && !obeys(g, r, then))) { out.held.push(n); return false; }
      now.state = then.state; return true;
    });
    return out;
  }
  // Mermaid flowchart. Pass {state} to colour the tasks by where the run is.
  // Add {log}, the lines the runner printed, to play the run back: each edge gets the step
  // it fires in, and the front matter says what every task was doing at each step.
  function mermaid(g, { log, ...live } = {}) {
    const LOOK = { running: "fill:#ffe600,stroke:#000,color:#000", pass: "fill:#000,stroke:#000,color:#fff", fail: "fill:#c9200f,stroke:#c9200f,color:#fff", skipped: "fill:#fff,stroke:#777,color:#555,stroke-dasharray:4 4", blocked: "fill:#fff,stroke:#c9200f,color:#b3150c,stroke-dasharray:4 4" };
    const id = n => /^(end|graph|flowchart|subgraph|style|linkStyle|class|classDef|click|default|direction|call|href|[ox])$/i.test(n) ? n + "_" : n;
    const st = n => live.state?.[n] ?? "waiting", used = STATES.filter(s => LOOK[s] && g.tasks.some(n => st(n) === s));
    const play = log && playback(g, log, live);
    return [...(play ? ["---", "config:", "  run:", ...play.tasks.map(([n, s]) => `    ${id(n)}: "${s}"`), "  runEdges:", ...play.steps.flatMap((x, i) => x.length ? [`    e${i + 1}: "${x.join(", ")}"`] : []), "---"] : []),
      "flowchart LR",
      ...g.tasks.map(n => `  ${id(n)}["${n}${st(n) === "waiting" ? "" : "<br/>" + st(n)}"]`),
      ...g.edges.map((e, i) => `  ${id(e.a)} ${play?.steps[i].length ? `e${i + 1}@` : ""}-->${e.label ? `|"${e.label.replace(/"/g, "#quot;").replace(/</g, "#lt;").replace(/>/g, "#gt;")}"|` : ""} ${id(e.b)}`),
      ...(play ? g.edges.flatMap((e, i) => play.steps[i].length ? [`  e${i + 1}@{ step: ${play.steps[i][0]} }`] : []) : []),
      ...used.map(s => `  classDef ${s} ${LOOK[s]}`),
      ...used.map(s => `  class ${g.tasks.filter(n => st(n) === s).map(id).join(",")} ${s}`)].join("\n");
  }
  // Turns a run's log into steps. A step begins each time a batch of tasks starts.
  function playback(g, log, live) {
    const seen = new Map(g.tasks.map(n => [n, []])), starts = {}, ended = {}, tries = {};
    let step = 0, starting = false, at0 = 0;
    for (const line of log) {
      const [, n, s] = /^(\w+) (\w+)/.exec(line) || [];
      if (!seen.has(n) || !STATES.includes(s)) continue;
      if (s === "running" && !starting) step++;
      starting = s === "running";
      if (s !== "waiting" && !starting) ended[n] = { s, at: ++at0 };
      const at = starting ? step : step + 1, past = seen.get(n);
      if (starting) { (starts[n] ||= []).push({ step, at: ++at0, ended: { ...ended } }); tries[n] = (tries[n] || 0) + 1; }
      if (past.at(-1)?.at === at) past.pop();
      past.push({ at, s: starting && tries[n] > 1 ? `running ${tries[n]}` : s });
    }
    // Every step an edge fired in: its target started, and its source had ended the right way since the target last did.
    const ends = (e, a) => {
      if (e.op === "set") return e.items.filter(x => mentioned(g, x).includes(a)).flatMap(x => ends(x, a));
      const text = JSON.stringify(e), said = [...text.matchAll(/"path":\["(pass|fail|skipped|blocked)"\]/g)].map(m => m[1]);
      return text.includes('"op":"not"') && said.length || [...text.matchAll(/"path":\["(\w+)"\]/g)].some(m => g.names.has(m[1])) ? STATES : said.length ? said : ["pass"];
    };
    const kept = e => ev(g, e.op === "*" || e.op === "count" ? e.a : e, live, null, []).items || [];
    const fires = ({ a, b }) => (starts[b] || []).filter((r, i, all) => {
      const end = r.ended[a]; if (!end || end.at < (all[i - 1]?.at ?? -1)) return false;
      const hit = c => c.src.includes(a) && (c.plain ? end.s === "pass" : ends(c.e, a).includes(end.s));
      return (g.back.get(b) || []).some(hit) || (g.when.get(b) || []).some(c => hit(c) && (c.plain || i < all.length - 1 || kept(c.e).includes(a)));
    }).map(r => r.step);
    return { tasks: [...seen].filter(x => x[1].length).map(([n, xs]) => [n, xs.map(x => `${x.at} ${x.s}`).join(", ")]),
      steps: g.edges.map(fires) };
  }
  // The words a task may answer with: the ones its outgoing edges ask about.
  function choices(g, n) {
    const out = new Set(), dive = e => {
      if (!e || typeof e !== "object" || e.op === "at") return;
      if (Array.isArray(e)) return e.forEach(dive);
      if (e.op === "look" && kind(g, e.path) === "data" && e.path.length === 1 && side(g, e) === "pass" && mentioned(g, e.a).includes(n)) out.add(e.path[0]);
      Object.values(e).forEach(dive);
    };
    for (const c of [...g.when.values(), ...g.back.values()].flat()) if (!c.plain) dive(c.e);
    return [...out];
  }
  // Did this task's answer match one of its conditional edges? A loop that is out of rounds no longer counts.
  function taken(g, n, live) {
    const hit = e => {
      if (!e || typeof e !== "object" || e.op === "at") return false;
      if (Array.isArray(e)) return e.some(hit);
      if (["test", "look", "any", "not"].includes(e.op)) return holds(e) && mentioned(g, e).includes(n) && ev(g, e, live, null, []).items.includes(n);
      return e.op === "name" ? g.names.has(e.v) && hit(g.names.get(e.v)) : Object.values(e).some(hit);
    };
    const holds = e => ["test", "look", "any", "not"].includes(e.op) && (isData(g, e) || holds(e.a));
    for (const cs of g.when.values()) if (cs.some(c => !c.plain && hit(c.e))) return true;
    for (const [b, cs] of g.back) if (left(g, b, live) && cs.some(c => !c.plain && hit(c.e))) return true;
    return false;
  }
  const left = (g, b, live) => (live.rounds?.[b] || 1) < (g.tables.get("rounds").get(b) ?? Infinity);
  const otherwise = (g, n, live) => live.state?.[n] === "pass" && !taken(g, n, live);
  // How a task ended, from what it answered.
  // A failure can have an answer too: pass failed = true, or answer "fail" followed by the rest, as in fail {"reason": "slow"}.
  function outcome(g, n, v, failed) {
    if (failed) return v === undefined || v === null || v === "" ? { state: "fail" } : { state: "fail", value: v };
    const f = typeof v === "string" && /^fail\s+(.+)$/s.exec(v);
    if (f) { let x = f[1]; try { x = JSON.parse(x); } catch {} return { state: "fail", value: x }; }
    if (v === undefined || v === null || v === "" || v === "pass") return { state: "pass" };
    if (v === "fail") return { state: "fail" };
    const words = choices(g, n);
    const open = [...g.when.values()].flat().some(c => c.src.includes(n) && (c.plain || JSON.stringify(c.e).includes(`{"op":"else","v":"${n}"}`)));
    if (typeof v === "string" && words.length && !words.includes(v) && !open) return { state: "fail", why: `answered "${v.slice(0, 60)}", expected ${words.join(" or ")}` };
    return { state: "pass", value: v };
  }
  /* Alloy 6 model of every possible run. Answers can be any JSON, but a graph only ever asks a few things of them, so each
     task gets one Alloy atom per kind of answer its conditions can tell apart. Order is modelled; clock time isn't. */
  const RESERVED = new Set("abstract after all always and as assert before but check disj else enum eventually exactly expect extends fact for fun historically iden iff implies in Int invariant let lone modifies module no none not once one open or pred private releases run seq set sig since some steps String sum this triggered univ until var exh part Task State Answer Round edge parents state said round next pass_says fail_says last_state last_said nothing ready bad over taken settles starts same settle start_ finish obeyed never_stuck my_query graph first other_runs steps_ t u st".split(" "));
  function alloy(g, ask = "") {
    const used = new Set(STATES), ids = new Map(), fresh = s => { let id = s; while (RESERVED.has(id) || used.has(id)) id += "_"; used.add(id); return id; };
    for (const n of g.tasks) ids.set(n, fresh(/^(v|q|can|round|loop|pend|go|rule|again)_/.test(n) ? n + "_" : n));
    const id = n => ids.get(n), join = xs => xs.length ? "(" + xs.join(" + ") + ")" : "none", team = ns => join(ns.map(id));
    let question = null; if (ask.trim()) { const P = parser(lex(ask)); question = P.expr(); P.end(); solve(g, question, {}); }

    // ----- a chain of [ ] that looks only at the task itself, and the set it filters -----
    const FILTER = ["test", "look", "any", "not"], wide = e => !!e && typeof e === "object" && (Array.isArray(e) ? e.some(wide) : ["next", "prev", "?", "at", "in", "else"].includes(e.op) || e.op === "name" && g.names.has(e.v) && wide(g.names.get(e.v)) || Object.values(e).some(wide));
    const local = e => FILTER.includes(e.op) && !(e.op === "look" && kind(g, e.path) === "set" && wide(g.names.get(e.path[0]))) && !(e.keep && !local(e.keep)) && !(e.items && !e.items.every(i => !FILTER.includes(i.op) || local(i)));
    const base = e => local(e) ? base(e.a) : e;
    const rebase = (e, n) => !local(e) ? { op: "name", v: n } : { ...e, a: rebase(e.a, n), ...(e.keep ? { keep: rebase(e.keep, n) } : {}), ...(e.items ? { items: e.items.map(i => rebase(i, n)) } : {}) };
    const true1 = (e, n, s, v) => ev(g, rebase(e, n), { state: { [n]: s }, value: v === undefined ? {} : { [n]: v }, rounds: {} }, null, []).items.length > 0;
    const data = e => local(e) && (isData(g, e) || data(e.a));
    const who = e => { try { const m = mentioned(g, base(e)); return m.length ? m : g.tasks; } catch { return g.tasks; } };
    const all = [...g.when.values(), ...g.back.values()].flat().filter(c => !c.plain).map(c => c.e).concat(g.rules.map(r => r.e), question ? [question] : []);
    const asks = new Map(), gather = e => {
      if (!e || typeof e !== "object") return; if (Array.isArray(e)) return e.forEach(gather);
      if (local(e)) { if (data(e)) asks.set(JSON.stringify(e), e); return gather(base(e)); }
      if (e.op === "name" && g.names.has(e.v)) return gather(g.names.get(e.v));
      Object.values(e).forEach(gather);
    }; gather(all);

    // ----- the kinds of answer each task can give -----
    const kinds = new Map();
    for (const n of g.tasks) {
      const mine = [...asks.values()].filter(e => who(e).includes(n)), paths = new Map(), words = new Set(), plain = new Set();
      const dive = e => {
        if (!e || typeof e !== "object") return; if (Array.isArray(e)) return e.forEach(dive);
        if (e.op === "look" && kind(g, e.path) === "data") { if (e.path.length === 1) words.add(e.path[0]); const k = e.path.join("."); paths.set(k, (paths.get(k) || new Set()).add(true)); }
        if (e.op === "test" && kind(g, e.path) !== "table") { const pts = typeof e.v === "number" ? [e.v - 1, e.v, e.v + 1] : [e.v]; if (e.path.length) { const k = e.path.join("."), s = paths.get(k) || new Set(); pts.forEach(p => s.add(p)); paths.set(k, s); } else pts.forEach(p => plain.add(p)); }
        dive(e.a); dive(e.keep); dive(e.items);
      }; dive(mine);
      // One word at a time, unless some condition wants two of them together: {"approve": true, "reject": true} isn't worth a warning.
      const both = new Set(), together = e => !e || typeof e !== "object" || e.op === "any" ? [] : [...(e.op === "look" && e.path.length === 1 && kind(g, e.path) === "data" ? [e.path[0]] : []), ...together(e.keep), ...together(e.a)];
      for (const e of mine) { const w = [...new Set(together(e))]; w.forEach(x => w.forEach(y => both.add(x + " " + y))); }
      const lone = o => { const w = [...words].filter(x => o[x] === true); return w.every(x => w.every(y => x === y || both.has(x + " " + y))); };
      let objects = [{}];
      for (const [k, pts] of paths) {
        const path = k.split("."), next = [];
        for (const o of objects) for (const p of [undefined, ...pts]) {
          const c = structuredClone(o); if (p !== undefined) { let t = c, ok = true; for (const s of path.slice(0, -1)) { if (t[s] !== undefined && typeof t[s] !== "object") { ok = false; break; } t = t[s] ??= {}; } if (!ok) continue; const last = path.at(-1); if (t[last] !== undefined) continue; t[last] = p; }
          if (lone(c)) next.push(c);
        }
        const seen = new Map(); for (const o of next) { const sig = JSON.stringify([o, 0].slice(1)) + mark(o); if (!seen.has(sig)) seen.set(sig, o); }
        objects = [...paths.keys()].at(-1) === k ? [...seen.values()] : next.slice(0, 4000);
      }
      function mark(v) { return mine.map(e => (true1(e, n, "pass", v) ? 1 : 0) + (true1(e, n, "fail", v) ? "x" : "")).join(); }
      const found = new Map([[mark(undefined), { atom: "nothing", v: undefined }]]);
      for (const v of [...words, ...plain, ...objects.filter(o => Object.keys(o).length)]) { const m = mark(v); if (!found.has(m)) found.set(m, { v }); }
      const list = [...found.values()];
      for (const k of list) if (!k.atom) {                    // named after what it satisfies
        const said = typeof k.v !== "object" ? [k.v] : [...paths.keys()].flatMap(p => { const x = dig(k.v, p.split(".")); return x === undefined ? [] : [x === true ? p : typeof x === "number" ? p + "_" + x : x]; });
        k.atom = fresh((n + "_" + (said.join("_") || "other")).replace(/-(?=\d)/g, "minus").replace(/\W+/g, "_"));
        k.why = typeof k.v === "string" ? k.v : JSON.stringify(k.v);
      }
      const fixedTo = g.does.get(n), end = fixedTo && !fixedTo.run ? outcome(g, n, fixedTo.is) : null, like = v => found.get(mark(v)) || list[0];
      const failing = new Map(); for (const k of list) { const m = mine.map(e => +true1(e, n, "fail", k.v)).join(); if (!failing.has(m)) failing.set(m, k); }
      kinds.set(n, { list, pass: end ? end.state === "pass" ? [like(end.value)] : [] : list, fail: end ? end.state === "fail" ? [like(end.value)] : [] : [...failing.values()] });
    }

    // ----- expressions; S is where to look: the run itself, or another one -----
    const NOW = { st: "state", sd: "said" }, others = new Map(); let vars = 0;
    const other = run => { if (!others.has(run)) { const k = run === "last" ? "last" : "run_" + String(run).replace(/\W/g, "_"); others.set(run, { st: k + "_state", sd: k + "_said" }); } return others.get(run); };
    const pick = (e, S) => STATES.flatMap(s => {               // the tasks this chain keeps, state by state
      const ns = who(e), v = n => kinds.get(n).list;
      if (s !== "pass" && s !== "fail") { const yes = ns.filter(n => true1(e, n, s)); return yes.length ? [yes.length === g.tasks.length ? `${S.st}.${s}` : `(${team(yes)} & ${S.st}.${s})`] : []; }
      const whole = ns.filter(n => v(n).every(k => true1(e, n, s, k.v))), part = ns.filter(n => !whole.includes(n));
      const atoms = part.flatMap(n => v(n).filter(k => k.atom !== "nothing" && true1(e, n, s, k.v)).map(k => k.atom)), silent = part.filter(n => v(n).some(k => k.atom === "nothing" && true1(e, n, s, k.v)));
      const bits = [...(whole.length ? [whole.length === g.tasks.length ? "Task" : team(whole)] : []), ...(atoms.length ? [`${S.sd}.${join(atoms)}`] : []), ...(silent.length ? [`(${team(silent)} & ${S.sd}.nothing)`] : [])];
      return bits.length ? [`(${S.st}.${s} & ${join(bits)})`] : [];
    });
    function set(e, S, q) {
      if (local(e)) return "(" + set(base(e), S, q) + " & " + join(pick(e, S)) + ")";
      switch (e.op) {
        case "?": return q;
        case "at": return set(e.a, other(e.run), q);
        case "else": return "(" + id(e.v) + " & (state.pass - taken))";
        case "name": return g.names.has(e.v) ? whole(g.names.get(e.v), S) : STATES.includes(e.v) ? `${S.st}.${e.v}` : id(e.v);
        case "set": return join(e.items.map(x => set(x, S, q)));
        case "next": return `(${set(e.a, S, q)}).${e.all ? "^" : ""}edge`;
        case "prev": return `${e.all ? "(^edge)" : "edge"}.(${set(e.a, S, q)})`;
        case "&": case "-": return `(${set(e.a, S, q)} ${e.op} ${set(e.b, S, q)})`;
        case "in": return `(${set(e.a, S, q)} & ${set(e.by, S, q)})`;
        case "look": return `(${set(e.a, S, q)} & ${set({ op: "name", v: e.path[0] }, S, q)})`;
        case "not": return `(${set(e.a, S, q)} - ${set(e.keep, S, q)})`;
        case "any": return join(e.items.map(x => set(x, S, q)));
        default: throw Error("a true/false answer can't be used as a set");
      }
    }
    const whole = (e, S) => { if (!hasHole(e)) return set(e, S); const q = "q_" + ++vars; return `{${q}: Task | ${truth(e, S, q)}}`; };
    const truth = (e, S, q) => e.op === "at" ? truth(e.a, other(e.run), q)
      : e.op === "*" ? `(${set(e.a.a, S, q)} in ${set(e.a, S, q)})`
      : e.op === "count" ? `(#${set(e.a, S, q)} ${e.c === "==" ? "=" : e.c} ${e.n})`
      : e.op === "same" ? `(${set(e.a, S, q)} = ${set(e.b, S, q)})`
      : e.op === "name" && g.names.has(e.v) && !hasHole(g.names.get(e.v)) ? truth(g.names.get(e.v), S, q) : `(some ${set(e, S, q)})`;
    const top = (e, S) => hasHole(e) ? `some ${whole(e, S)}` : truth(e, S);

    // ----- when things happen -----
    const limit = b => g.tables.get("rounds").get(b) ?? Infinity, loops = [...g.back].map(([b, cs]) => ({ b, cs, all: [...new Set([b, ...forward(g, b)])], left: limit(b) === Infinity ? "" : `not (${id(b)}.round = round_${limit(b)})` }));
    const top1 = Math.max(1, ...loops.map(l => limit(l.b)).filter(isFinite));
    const holds = c => c.plain ? `(${team(c.src)} in (state.pass - taken))` : truth(c.e, NOW);
    const hits = [], hit = (e, when) => { if (!e || typeof e !== "object" || e.op === "at") return; if (Array.isArray(e)) return e.forEach(x => hit(x, when)); if (local(e)) { if (data(e)) hits.push(when ? `{q_t: Task | ${when} and q_t in ${set(e, NOW)}}` : set(e, NOW)); return; } if (e.op === "name") { if (g.names.has(e.v)) hit(g.names.get(e.v), when); return; } Object.values(e).forEach(x => hit(x, when)); };
    for (const cs of g.when.values()) cs.forEach(c => c.plain || hit(c.e)); for (const l of loops) l.cs.forEach(c => c.plain || hit(c.e, l.left));
    const conds = g.tasks.map(n => [n, g.when.get(n) || []]).filter(x => x[1].length);
    const ready = conds.map(([n, cs]) => `  t = ${id(n)} implies (${cs.map(holds).join(" and ")})`);
    const bad = conds.flatMap(([n, cs]) => cs.filter(c => c.plain && c.src.length).map(c => `(t = ${id(n)} and not ${holds(c)} and some ${team(c.src)} & state.(fail + blocked))`));
    const pend = loops.map((l, i) => `pred pend_${i + 1} { ${l.left ? l.left + " and " : ""}(${l.cs.map(c => `(over[${team(c.src)}] and ${holds(c)})`).join(" or ")}) }   // back to ${l.b}`);
    const rules = g.rules.map((r, i) => `pred rule_${i + 1}[st: Task -> State] { ${top(r.e, { st: "st", sd: "said" })} }   // ${r.text}`);
    const held = rules.map((_, i) => ` and not (rule_${i + 1}[state] and not rule_${i + 1}[state ++ (t -> running)])`).join("");
    const asked = question && top(question, NOW);

    const rounds = n => Math.max(1, ...loops.filter(l => l.all.includes(n)).map(l => isFinite(limit(l.b)) ? limit(l.b) : 3)), ends = g.tasks.reduce((s, n) => s + rounds(n), 0);
    const steps = Math.min(3 * ends + 2, 2 * ends + 4 + top1 * 2), biggest = Math.max(g.tasks.length, ...(JSON.stringify([...all, ...g.names.values()]).match(/"n":(\d+)/g) || []).map(s => +s.slice(4)));
    const scope = ` for 4 but ${Math.ceil(Math.log2(biggest + 1)) + 1} Int, 1..${steps} steps`;
    const atoms = [...kinds.values()].flatMap(k => k.list).filter(k => k.atom !== "nothing"), past = [...others.values()];
    const map = (f, name) => `  ${name} = ` + g.tasks.map(n => `${id(n)} -> ${join(f(n))}`).join("\n    + ");
    const quiet = "  said' = said\n  round' = round\n", chain = (list, last) => list.reduceRight((rest, [when, then]) => `(${when}) implies ${then} else (${rest})`, last);
    return ["// Every possible run of this graph. Open it in Alloy 6 and choose Execute > Execute All.",
      "// Any task may fail, and may give any of the answers below. Answers that match several words at once are left out, unless a condition asks for two.",
      "abstract sig State {}", `one sig ${STATES.join(", ")} extends State {}`, "",
      "// The kinds of answer the graph can tell apart, each with an example", "abstract sig Answer {}", `one sig ${["nothing", ...atoms.map(k => k.atom)].join(", ")} extends Answer {}`, ...atoms.map(k => `//   ${k.atom}: ${k.why}`), "",
      "abstract sig Round { next: lone Round }", `one sig ${Array.from({ length: top1 }, (_, i) => "round_" + (i + 1)).join(", ")} extends Round {}`, "",
      "abstract sig Task {", "  edge: set Task, parents: set Task, pass_says: set Answer, fail_says: set Answer,", ...past.map(p => `  ${p.st}: one State, ${p.sd}: one Answer,`), "  var state: one State, var said: one Answer, var round: one Round", "}", `one sig ${g.tasks.map(id).join(", ")} extends Task {}`, "",
      "fact graph {", map(n => (g.next.get(n) || []).map(id), "edge"), map(n => [...new Set((g.when.get(n) || []).flatMap(c => c.src))].map(id), "parents"),
      map(n => kinds.get(n).pass.map(k => k.atom), "pass_says"), map(n => kinds.get(n).fail.map(k => k.atom), "fail_says"),
      `  next = ${top1 > 1 ? Array.from({ length: top1 - 1 }, (_, i) => `round_${i + 1} -> round_${i + 2}`).join(" + ") : "none -> none"}`, "}",
      "fact first { all t: Task | t.state = waiting and t.said = nothing and t.round = round_1 }",
      ...(past.length ? ["// Another run can have ended any way at all", "fact other_runs {", ...past.map(p => `  all t: Task | (t.${p.st} = pass and t.${p.sd} in t.pass_says) or (t.${p.st} = fail and t.${p.sd} in t.fail_says) or (t.${p.st} in (skipped + blocked) and t.${p.sd} = nothing)`), "}"] : []), "",
      "// Tasks whose answer matched a conditional edge, so a plain | isn't taken", `fun taken: set Task { ${join(hits)} }`,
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
  return { load, query, step, broken, forward, choices, outcome, mermaid, alloy, STATES };
})();
if (typeof module !== "undefined") module.exports = Graph;

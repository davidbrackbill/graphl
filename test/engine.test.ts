import { expect, test } from "bun:test";
import {
  alloy,
  condition,
  evaluate,
  holds,
  load,
  mermaid,
  possible,
  query,
  type Values,
} from "../src/index.ts";

test("false is an answer, absence is neither answer", () => {
  const g = load("weekend >> relax\n!weekend >> work\n!relax >> chores");
  expect(evaluate(g)).toEqual({ ready: ["weekend"], values: {} });
  expect(query(g, "!weekend").yes).toBe(false);
  expect(evaluate(g, { weekend: false }).ready).toEqual(["work"]);
  expect(evaluate(g, { weekend: true, relax: false }).ready).toEqual(["chores"]);
  expect(evaluate(g, { weekend: false, work: false })).toEqual({
    values: { weekend: false, work: false },
    ready: [],
  });
  expect(() => evaluate(g, { weekend: false, relax: false })).toThrow();
});

test("either outcome is two ordinary arrows", () => {
  const g = load("x >> y\n!x >> y");
  expect(evaluate(g).ready).toEqual(["x"]);
  for (const x of [true, false]) expect(evaluate(g, { x }).ready).toEqual(["y"]);
  expect(query(g, "x.").nodes).toEqual(["y"]);
});

test("groups, thresholds and mixed literals", () => {
  const g = load("// votes\n{a b\n c} > 1 >> {d e}\n!{a b c} >= 2 >> f\n{a !b} >> h");
  expect(evaluate(g, { a: true, b: false }).ready).toEqual(["c", "h"]);
  expect(evaluate(g, { a: true, b: false, c: false }).ready.sort()).toEqual(["f", "h"]);
  expect(evaluate(g, { a: true, b: true }).ready).toEqual(["c", "d", "e"]);
  expect(query(g, "!{a b c}", { a: true, c: false }).yes).toBe(true);
  expect(query(g, "{a !b c} >= 2", { a: true, b: false }).yes).toBe(true);
});

test("named chain input and derived output work before and after a definition", () => {
  const g = load("begin >> pair >> report\npair = x >> y\n!pair >> revise");
  expect(evaluate(g).ready).toEqual(["begin"]);
  expect(evaluate(g, { begin: true, x: false }).values.pair).toBeUndefined();
  const s = evaluate(g, { begin: true, x: true, y: false });
  expect(s.values.pair).toBe(false);
  expect(s.ready).toEqual(["revise"]);
  expect(query(g, ":report").nodes.sort()).toEqual(["begin", "pair", "x", "y"]);
  expect(() => evaluate(g, { pair: true })).toThrow();
  const group = load("both = {a b}\n!both >> c");
  expect(evaluate(group, { b: false }).ready).toEqual(["a", "c"]);
  expect(evaluate(group, { a: true, b: true }).values.both).toBe(true);
});

test("traverse immediate and transitive dependencies regardless of outcomes", () => {
  const g = load("a >> {b c} >> d\n!a >> e");
  for (const [s, nodes] of Object.entries({
    "a.": ["b", "c", "e"],
    ".d": ["b", "c"],
    ":d": ["a", "b", "c"],
    "a:": ["b", "c", "d", "e"],
    "e:": [],
  }))
    expect(query(g, s).nodes).toEqual(nodes);
  for (const bad of ["a >> b", "a\nb", ":x", "a@", "a[1]", "!", ""])
    expect(() => query(g, bad)).toThrow();
});

test("counterexample for two arrows is impossible with a join", () => {
  for (const join of [true, false]) {
    const g = load(
      "build >> {lint test}\n" +
        (join ? "{lint test} >> deploy" : "lint >> deploy\ntest >> deploy"),
    );
    const w = condition(g, "{deploy !test}");
    const result = possible(g, w);
    expect(result.status).toBe(join ? "impossible" : "possible");
    if (result.status === "possible")
      expect(holds(w, evaluate(g, result.choices).values)).toBe(true);
    expect(possible(g, w, 1).status).toBe("limit");
    expect(mermaid(g).includes('{"all"}')).toBe(join);
  }
});

test("contradictory branches cannot meet, even with names that are Mermaid keywords", () => {
  const g = load("end >> x\n!end >> x_\n{x x_} >> impossible");
  expect(possible(g, condition(g, "impossible")).status).toBe("impossible");
  const chart = mermaid(g, evaluate(g), ["end"]);
  expect(chart).toContain("stroke:#135ee8");
  expect(chart).toContain('n1["x"]');
  expect(chart).toContain('n2["x_"]');
  const model = alloy(g, condition(g, "impossible"));
  expect(model).toContain("run possible");
  expect(model).toContain("N_end.answer = No");
});

test("rejected syntax reports a source line", () => {
  for (const src of [
    "",
    "a >> a",
    "a >> b\nb >> c\nc >> a",
    "x = a >> b\nb >> x",
    "x = a >> b\ny = x >> z",
    "x = a >> b\nx = c >> d",
    "{a a} >> b",
    "{} >> b",
    "{a b} >= 3 >> c",
    "a >> !b",
    "! >> b",
    ">> c",
    "a >> 0",
    "a@ >> b",
    "a[] >> b",
    "a[1] >> b",
    'a = "echo hi"',
    '{ cron = "*" }',
    "a { tries = 3 }",
    "constructor",
    "{a b",
    "!!a >> b",
  ])
    expect(() => load(src)).toThrow(/Line \d+/);
});

test("possibility agrees with exhaustive assignments on generated DAGs", () => {
  let seed = 21;
  const random = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
  const sign = () => (random(2) ? "!" : "");
  const names = ["a", "b", "c", "d", "e", "f"];
  for (let i = 0; i < 150; i++) {
    const lines = [...names];
    for (let j = 2; j < names.length; j++) {
      const a = names[random(j)],
        b = names.find((n) => n !== a)!;
      lines.push(`{${sign()}${a} ${sign()}${b}} >= ${1 + random(2)} >> ${names[j]}`);
      if (random(2)) lines.push(sign() + a + " >> " + names[j]);
    }
    const g = load(lines.join("\n"));
    const w = condition(g, `{${sign()}d ${sign()}e ${sign()}f} >= ${1 + random(3)}`);
    let found = false;
    for (let bits = 0; bits < 64 && !found; bits++) {
      const values: Values = {};
      names.forEach((n, k) => {
        const incoming = g.inputs.get(n)!;
        if (!incoming.length || incoming.some((w) => holds(w, values)))
          values[n] = !!(bits & (1 << k));
      });
      found = holds(w, values);
    }
    expect(possible(g, w).status).toBe(found ? "possible" : "impossible");
  }
});

test("bundled examples load and export", async () => {
  for (const name of ["ci", "release", "check"]) {
    const g = load(await Bun.file(name + ".graph").text());
    expect(mermaid(g)).toStartWith("flowchart LR");
    expect(alloy(g)).toContain("run reach_");
  }
});

import { expect, test } from "bun:test";
import * as G from "../src/index.ts";
const Old = require("./old-engine.cjs");

// A small repeatable random number generator, so a failure can be replayed.
let seed = 20261224;
const R = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n, pick = <T>(a: T[]) => a[R(a.length)];

function program() {
  const T = ["a", "b", "c", "d", "e"].slice(0, 3 + R(3)), L = [T.join(" >> ")];
  const cond = (x: string) => pick([`${x}[fail]`, `${x}[yes]`, `${x}[no]`, `${x}[v == p & n < 3]`, `${x}[!v == p]`, `${x}[fail & why == slow]`, `${x}[{yes fail}]`, `${x}[pass]`, `${x}[> 3]`, `${x}[s.t]`, x, x]);
  for (let k = 0; k < 2 + R(4); k++) L.push(pick([`${cond(pick(T))} >> ${pick(T)}`, `{${cond(pick(T))} ${cond(pick(T))}} >> ${pick(T)}`, `{${T[0]} ${pick(T)}}[pass] > 0 >> ${pick(T)}`, `grp = ${T[1]} >> x${k}`]));
  for (const x of T) if (!R(2)) L.push(`${x}[rounds] = ${1 + R(3)}`);
  if (!R(4)) L.push(`{${T.slice(0, 3).join(" ")}}[running] < 2`);
  if (!R(4)) L.push("fail >> alert"); if (!R(4)) L.push(`${pick(T)}[pass]@last >> late`); if (!R(5)) L.push(`${pick(T)} = ${pick(["yes", "fail", "7", '"echo"'])}`);
  return L.join("\n");
}
const answers: G.Json[] = ["yes", "no", 2, 7, { v: "p", n: 1 }, { v: "q", n: 9 }, { why: "slow" }, { s: { t: 1 } }, [1, "yes"]];
const attempt = (f: () => unknown) => { try { return JSON.parse(JSON.stringify(f() ?? null)); } catch (e) { return "Error: " + (e as Error).message; } };
const queries = ["fail", "?[yes]", "?. > 1", "a: & :c", "?[v]", "*{a b}[pass]", "{a b} == .c", "? & ?:", "a[rounds]", "fail - fail@last", "?[!yes]", "a[", "nope"];

test("the typed engine agrees with the old one on random graphs", () => {
  let graphs = 0, situations = 0;
  for (let i = 0; i < 600; i++) {
    const src = program(), a = attempt(() => (G.load(src), 1)), b = attempt(() => (Old.load(src), 1));
    expect(a).toEqual(b); if (a !== 1) continue; graphs++;
    const g = G.load(src), o = Old.load(src);
    expect({ tasks: g.tasks, edges: g.edges, does: [...g.does] }).toEqual({ tasks: o.tasks, edges: o.edges, does: [...o.does] });
    if (i % 6 === 0) expect(attempt(() => G.alloy(g, "fail"))).toEqual(attempt(() => Old.alloy(o, "fail")));
    for (let k = 0; k < 40; k++) {
      const state: Record<string, G.State> = {}, value: Record<string, G.Json> = {}, rounds: Record<string, number> = {};
      for (const n of g.tasks) { state[n] = pick([...G.STATES]); if (["pass", "fail"].includes(state[n]) && R(3)) value[n] = pick(answers); rounds[n] = 1 + R(3); }
      const live = { state, value, rounds, at: R(2) ? () => ({ state: Object.fromEntries(Object.entries(state).reverse()), value: {}, rounds: {}, going: !!R(2) }) : undefined };
      const fixed = live.at && live.at(); if (fixed) live.at = () => fixed;
      expect(G.step(g, live)).toEqual(Old.step(o, live)); situations++;
      const q = pick(queries); expect(attempt(() => G.query(g, q, live))).toEqual(attempt(() => Old.query(o, q, live)));
      if (k % 10 === 0) { const log = g.tasks.flatMap(n => [`${n} running`, `${n} ${state[n]}`]); expect(G.mermaid(g, { ...live, log })).toEqual(Old.mermaid(o, { ...live, log })); }
    }
  }
  console.log(`${graphs} graphs, ${situations} situations`);
  expect(graphs).toBeGreaterThan(300);
});

test("mistakes in a program give the same messages", () => {
  for (const s of ["a >> ", "a + b", "a >> b[fail]", "a[retries] = 2", "a[state] = pass\na >> b", "a[x >= 3] >> b", "a b", "x = y >> z\nx = q", "a >> b\nx[pass]@first >> b", "a = b >> a", "fail >> a", '"x" >> a', "a >> b\na = pass\na = fail"])
    expect(attempt(() => (G.load(s), 1))).toEqual(attempt(() => (Old.load(s), 1)));
});

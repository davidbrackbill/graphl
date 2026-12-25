import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as G from "../src/index.ts";
const { compare } = require("./alloy-model.cjs")(G) as { compare: (name: string, src: string, ask?: string) => { states: number; steps: number; wrong: number; longest: number; scope: number; possible: boolean } };

const ci = readFileSync(join(import.meta.dir, "../ci.graph"), "utf8");
const GRAPHS: [string, string, string?, boolean?][] = [
  ["never merges after a rejection", ci, "merge[running] & {review[verdict == reject]}", false],
  ["merge and tell_me never overlap", ci, "{merge tell_me}[running] > 1", false],
  ["words", "ticket >> sort\nsort[bug] >> fix\nsort[question] >> reply\nsort[{spam duplicate}] >> close\nsort >> person", ".fix[bug]", true],
  ["votes", "build >> {ann bob cy}\n{ann bob cy}[approve] > 1 >> publish\n{ann bob cy}[reject] > 1 >> rework", "{publish rework}[pass] == 2", false],
  ["a limit", "s >> {a b c d} >> f\n{a b c d}[running] < 3", "{a b c d}[running] > 2", false],
  ["numbers", "b >> cov\ncov[< 80] >> t\ncov[pass] >> r\ncov[!> 90] >> q\ncov[80] >> z"],
  ["why it failed", "a[fail & reason == slow] >> big\na[fail & !reason == slow] >> look\na[reason == slow] >> never\na >> c"],
  ["two loops", "a >> b >> c\nb[fail] >> a\nc[redo] >> b\na[rounds] = 2\nb[rounds] = 2\nc >> d"],
  ["the run before", "x >> load\nload[pass]@last >> load\n{fail - fail@last} >> new\nx[deep.ok & n > 2] >> y"],
  ["cleaning up", "create >> train >> score >> report\nover = {pass fail skipped blocked}\ncreate >> remove\n*{train score}[over] >> remove", "{create[pass] remove[skipped]} == 2", false],
];
for (const [name, src, ask, possible] of GRAPHS) test(`the Alloy model matches the engine: ${name}`, () => {
  const r = compare(name, src, ask);
  expect(r.wrong).toBe(0); expect(r.longest).toBeLessThanOrEqual(r.scope); expect(r.steps).toBeGreaterThan(20);
  if (ask) expect(r.possible).toBe(possible!);
}, 30000);

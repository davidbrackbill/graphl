import { expect, test } from "bun:test";
import * as G from "../src/index.ts";
import { together } from "../src/load.ts";
import { cron, pause } from "../src/time.ts";

// Ends jobs in turns: everything running ends together.
function play(src: string, ends: Record<string, string> = {}) {
  const g = G.load(src),
    p = G.fresh(),
    how = Object.fromEntries(Object.entries(ends).map(([n, s]) => [n, G.read(s)]));
  G.start(g, p);
  for (let k = 0; k < 200 && G.active(g, p).length; k++) {
    const go = G.active(g, p),
      run = go.filter((a) => a.state === "running"),
      rest = go.filter((a) => a.state === "backoff");
    for (const a of run)
      Object.assign(
        a,
        how[a.job]?.[Math.min(a.try, how[a.job].length) - 1] ?? { state: "pass", code: 0 },
      );
    G.advance(g, p, run, rest);
  }
  const ran = Object.fromEntries(
    g.tasks.map((n) => [n, p.attempts.filter((a) => a.job === n && !a.spent).length]),
  );
  return { g, p, ran, says: G.summary(G.verdict(g, p)) };
}
const CI =
  "!{check_ci test review} >> patch >> test >> review >> merge\n!{patch merge} >> tell_me\npatch { tries = 3 }\ntest { tries = 3 }\nreview { tries = 3 }";

test("ci goes round until it passes", () => {
  const r = play(CI, { check_ci: "1", test: "1, 0", review: "1, 0" });
  expect(r.ran).toEqual({ check_ci: 1, test: 3, review: 2, patch: 3, merge: 1, tell_me: 0 });
  expect(r.says).toBe("Run passed. Never ran: tell_me");
});
test("running out of tries fails the run, and what reacts to it still starts", () => {
  const r = play(CI, { check_ci: "1", test: "1" });
  expect(r.ran.tell_me).toBe(1);
  expect(r.says).toBe("Run failed: patch ran out of tries. Never ran: review, merge");
  expect(r.p.frames.flatMap((f) => f.log)).toContain("patch fail: exhausted after 3 tries");
});
test("a failure that a line reacts to doesn't fail the run", () => {
  expect(play("a >> b\n!a >> c", { a: "1" }).says).toBe("Run passed. Never ran: b");
  expect(play("a >> b", { a: "1" }).says).toBe(
    "Run failed: nothing reacts to a failing. Never ran: b",
  );
  expect(play("a[2] >> b", { a: "1" }).says).toContain("nothing reacts to a");
});
test("two lines into a job don't run it twice, and a loop leaves other jobs alone", () => {
  expect(play("a >> c\nb >> c").ran.c).toBe(1);
  expect(
    play("p >> {t lint}\n!t >> p\n{t lint} >> done\np { tries = 2 }\nt { tries = 2 }", {
      t: "1, 0",
    }).ran,
  ).toEqual({ p: 2, t: 2, lint: 1, done: 1 });
});
test("groups and counts", () => {
  const votes = (s: string, e: Record<string, string>) =>
    play(`{a b c}${s} >> yes\n!{a b c}${s} >> no`, e).ran;
  expect(votes("", {})).toMatchObject({ yes: 1, no: 0 });
  expect(votes("", { a: "1" })).toMatchObject({ yes: 0, no: 1 });
  expect(votes(" > 1", { a: "1" })).toMatchObject({ yes: 1, no: 0 });
  expect(votes(" >= 2", { a: "1", b: "1" })).toMatchObject({ yes: 0, no: 1 });
  expect(play("{!a !b} >> c", { a: "1" }).ran.c).toBe(0);
  expect(play("{!a !b} >> c", { a: "1", b: "1" }).ran.c).toBe(1);
});
test("exit codes and JSON", () => {
  expect(play("a[2] >> x\na[3] >> y\n!a >> z", { a: "2" }).ran).toMatchObject({ x: 1, y: 0, z: 1 });
  const e = { a: '{"risk": 3, "s": {"t": "ok"}, "list": []}' };
  expect(
    play(
      "a[risk < 4 & s.t == ok] >> x\na[list | risk > 9] >> y\na[!list] >> z\n!a[risk < 4] >> w",
      e,
    ).ran,
  ).toMatchObject({ x: 1, y: 0, z: 1, w: 0 });
});
test("a loop waits for the rest of it to finish", () => {
  const g = G.load(
      "p >> {t l} >> done\n!{t l} >> p\np { tries = 2 }\nt { tries = 2 }\nl { tries = 2 }",
    ),
    p = G.fresh();
  G.start(g, p);
  const end = (n: string, code = 0) =>
    G.advance(g, p, [Object.assign(G.current(p, n)!, { state: code ? "fail" : "pass", code })]).map(
      (a) => a.job,
    );
  expect(end("p")).toEqual(["t", "l"]);
  expect(end("t", 1)).toEqual([]);
  expect(p.later.length).toBe(1);
  const saved = JSON.parse(JSON.stringify(p));
  Object.assign(p, saved);
  expect(end("l", 1)).toEqual(["p"]);
  expect(G.states(g, p)).toMatchObject({ t: "waiting", l: "waiting", p: "running" });
  expect(end("p")).toEqual(["t", "l"]);
  expect(end("l")).toEqual([]);
  expect(end("t")).toEqual(["done"]);
});

let seed = 20261225;
const R = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >> 12) % n,
  pick = <T>(a: T[]) => a[R(a.length)];
test("random graphs, with jobs ending in any order, always finish and keep the rules", () => {
  let loops = 0,
    waits = 0;
  for (let i = 0; i < 10000; i++) {
    const T = ["a", "b", "c", "d", "e", "f"].slice(0, 2 + R(5)),
      one = (): string => pick([pick(T), "!" + pick(T), `${pick(T)}[2]`, `${pick(T)}[x < 3]`]);
    const side = () =>
      pick([
        one,
        () => `{${one()} ${one()}}`,
        () => `!{${one()} ${one()} ${one()}} > 1`,
        () => `${one()} | ${one()}`,
      ])();
    const src = [
      T.join(" >> "),
      ...Array.from({ length: 1 + R(4) }, () => `${side()} >> ${pick(T)}`),
      ...T.filter(() => R(4)).map(
        (n) => `${n} { tries = ${2 + R(3)}${R(3) ? "" : ' backoff = linear "1m"'} }`,
      ),
    ].join("\n");
    const g = G.load(src);
    let p = G.fresh();
    G.start(g, p);
    for (let k = 0; ; k++) {
      if (k > 300) throw Error("never ends:\n" + src);
      const go = G.active(g, p);
      if (!go.length) break;
      const a = pick(go),
        had = p.later.length;
      if (a.state === "backoff") G.advance(g, p, [], [a]);
      else {
        Object.assign(
          a,
          pick([
            { state: "pass", code: 0 },
            { state: "pass", code: 0, json: { x: R(5) } },
            { state: "fail", code: 1 },
            { state: "fail", code: 2 },
          ]),
        );
        G.advance(g, p, [a]);
      }
      if (p.later.length > had) waits++;
      p = JSON.parse(JSON.stringify(p));
    }
    const all = src + "\n" + p.frames.flatMap((f) => f.log).join("\n");
    if (p.later.length) throw Error("left hanging:\n" + all);
    for (const n of g.tasks) {
      const ran = p.attempts.filter(
        (x) => x.job === n && (x.state === "pass" || x.state === "fail") && !x.spent,
      ).length;
      if (ran > 1) loops++;
      if (ran > g.jobs.get(n)!.tries) throw Error(`${n} ran ${ran} times:\n${all}`);
      if (ran > 1 && !together(g, n, n)) throw Error(`${n} isn't in a loop but ran twice:\n${all}`);
    }
    G.mermaid(g, p);
    G.mermaid(g, p, { detail: true, replay: false });
  }
  console.log(`${loops} jobs went round again, ${waits} loops had to wait`);
  expect(loops).toBeGreaterThan(500);
  expect(waits).toBeGreaterThan(50);
});

test("questions", () => {
  const { g, p } = play(CI, { check_ci: "1" }),
    ask = (q: string) => {
      const v = G.query(g, q, G.ends(g, p));
      return v.yes ?? v.jobs.join(" ");
    };
  expect(
    ["!check_ci", "{test review}", "!test", ".patch", "patch.", ":patch", "merge:"].map(ask),
  ).toEqual([
    true,
    true,
    false,
    "check_ci test review",
    "test tell_me",
    "check_ci test review patch",
    "tell_me",
  ]);
  expect(() => ask("nope")).toThrow("There's no job called nope");
  expect(() => ask("test & review")).toThrow("use braces");
});
test("mistakes are explained", () => {
  for (const [src, says] of [
    ["a | b", "the arrow is >>"],
    ["a[pass] >> b", "Write just a"],
    ["a[fail] >> b", "Write !a"],
    ["*{a b} >> c", "drop the *"],
    ["a >> b | c", "use {a b} to start both"],
    ["a >> !b", "does nothing"],
    ["a[tries] = 3", "Settings go in a block"],
    ['a = "x"', "Settings go in a block"],
    ["a { rounds = 3 }", "no setting called rounds"],
    ["a { tries = 0 }", "1 or more"],
    ["a & b >> c", "use braces"],
    ["!(a & b) >> c", "with braces"],
    ["{a b", "needs a closing }"],
    ["a >>", "Expected a job's name"],
    ["a[x = 1] >> b", "Compare with =="],
    ["a[x < big] >> b", "needs a number"],
    ["{a b} > 2 >> c", "only 2"],
    ["a { tries = 1 }\na { tries = 2 }", "Line 2: a already has a block"],
    ['a { timeout = "10 parsecs" }', "A time is a number"],
    ['a { cron = "61 * * * *" }', "out of range"],
    ['a { backoff = often "1s" }', "exponential or linear"],
    ["a { when = b }", "no setting called when"],
    ['a { run = "\\d" }', "backslash"],
  ])
    expect(() => G.load(src)).toThrow(says);
});
test("times", () => {
  const p = (how: "fixed" | "linear" | "exponential", most?: string) =>
    [1, 2, 3, 4]
      .map((k) => pause({ how, first: "0.1s", most }, k))
      .join(" ")
      .trim();
  expect([p("fixed"), p("linear"), p("exponential", "0.3s")]).toEqual([
    "0.1s 0.1s 0.1s",
    "0.1s 0.2s 0.3s",
    "0.1s 0.2s 0.3s",
  ]);
  const c = cron("*/15 9-17 * * 1-5");
  expect([
    c(new Date(2026, 11, 25, 9, 30)),
    c(new Date(2026, 11, 26, 9, 30)),
    c(new Date(2026, 11, 25, 9, 31)),
  ]).toEqual([true, false, false]);
});
test("the chart says what happened on each try", () => {
  const { g, p } = play(CI, { check_ci: "1", test: "1, 0" });
  p.attempts.find((a) => a.job === "test")!.said = 'want "<b>" | got [1]';
  const s = G.mermaid(g, p, { detail: true, replay: false });
  expect(s).toContain(
    "test<br/>1. fail, exit 1<br/>want #34;#60;b#62;#34; #124; got #91;1#93;<br/>2. pass",
  );
  expect(s).toContain("tell_me<br/>hasn't run");
  expect(s).not.toContain("run:");
  const l = play("s >> t\n!s >> f >> s\ns { tries = 2 }", { s: "1, 0" });
  expect(G.states(l.g, l.p).f).toBe("waiting");
  for (const detail of [true, false])
    expect(G.mermaid(l.g, l.p, { detail })).toContain("class s,t,f pass");
  expect(G.mermaid(g, p)).toContain('test: "3 running, 4 fail exit 1');
});

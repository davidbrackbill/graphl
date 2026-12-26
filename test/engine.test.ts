import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import * as G from "../src/index.ts";
import { cron, pause } from "../src/time.ts";

/** Ends jobs in turns: everything running ends together. `ends` are exit codes, one per run. */
function play(src: string, ends: Record<string, string> = {}) {
  const g = G.sketch(src);
  const p = G.fresh();
  G.advance(g, p);
  for (let k = 0; k < 200 && !G.finished(g, p); k++) turn(g, p, ends);
  const ran = Object.fromEntries(g.tasks.map((n) => [n, G.tries(p, n).length]));
  const v = G.verdict(g, p);
  return { g, p, ran, code: v.code, says: G.summary(v) };
}
function turn(g: G.Graph, p: G.Progress, ends: Record<string, string>) {
  const go = G.active(g, p);
  const run = go.filter((a) => a.state === "running");
  for (const a of run) {
    const codes = G.read(ends[a.job] ?? "0");
    finish(a, codes[Math.min(a.n, codes.length) - 1]);
  }
  G.advance(
    g,
    p,
    run,
    go.filter((a) => a.state === "backoff"),
  );
}
const finish = (a: G.Attempt, code: number) =>
  Object.assign(a, { state: code ? "fail" : "pass", code });

const CI = `fix = patch >> test >> review
fix { tries = 3 }
check_ci[1] >> fix >> merge
! >> tell_me
[] >> cleanup`;

test("a chain is tried again from the top until it passes", () => {
  const r = play(CI, { check_ci: "1", test: "1, 0", review: "1, 0" });
  expect(r.ran).toEqual({
    fix: 3,
    patch: 3,
    test: 3,
    review: 2,
    check_ci: 1,
    merge: 1,
    tell_me: 0,
    cleanup: 1,
  });
  expect(r.says).toBe("Ended with 0. Never ran: tell_me");
});
test("a chain that gives up fails the graph, and nothing after it starts", () => {
  const r = play(CI, { check_ci: "1", test: "1" });
  expect(r.ran).toMatchObject({ test: 3, review: 0, merge: 0, tell_me: 1, cleanup: 1 });
  expect(r.says).toBe("Ended with 1: fix failed. Never ran: review, merge");
});
test("nothing to do is a pass, and a code nobody expected is passed on", () => {
  expect(play(CI).ran).toMatchObject({ fix: 0, merge: 0, tell_me: 0, cleanup: 1 });
  expect(play(CI).code).toBe(0);
  expect(play(CI, { check_ci: "7" })).toMatchObject({ code: 7, ran: { fix: 0, tell_me: 1 } });
});
test("nothing sees a failure until the last try", () => {
  const src = "fetch >> load\n!fetch >> use_cache >> 0\nfetch { tries = 3 }";
  expect(play(src, { fetch: "1, 1, 0" })).toMatchObject({
    code: 0,
    ran: { fetch: 3, load: 1, use_cache: 0 },
  });
  expect(play(src, { fetch: "22" })).toMatchObject({
    code: 0,
    ran: { fetch: 3, load: 0, use_cache: 1 },
  });
  expect(play("w = a >> b\nw { tries = 2 }\nb { tries = 3 }", { b: "1" }).ran).toEqual({
    w: 2,
    a: 2,
    b: 6,
  });
});
test("wildcards observe failures and numeric endings handle their paths", () => {
  const code = (src: string, ends: Record<string, string>) => play(src, ends).code;
  expect(code("a >> b\n!a >> c", { a: "5" })).toBe(5);
  expect(code("a >> b\n!a >> c >> 0", { a: "5" })).toBe(0);
  expect(code("a >> b\n!a >> c >> 3", { a: "5" })).toBe(3);
  expect(code("a >> b\n!a >> c >> 3", { a: "5", c: "6" })).toBe(5); // the number was never reached
  expect(code("a >> b\n!a >> c >> 0\nother", { a: "5", other: "9" })).toBe(9); // and only covers its own failure
  expect(code("a >> 3", {})).toBe(3);
  expect(code("db >> t\nt[] >> drop", { t: "7" })).toBe(7);
  expect(code("w = a >> !b >> c >> 4\nw[4] >> d >> 0", { b: "1" })).toBe(0);
});
test("lines about the whole graph wait for everything, and see its code", () => {
  const src =
    "a >> b\n!a >> c >> 3\n[] >> always\n! >> failed\n[3] >> three\n[4] >> four\n>> passed >> next";
  expect(play(src, { a: "1" }).ran).toMatchObject({
    always: 1,
    failed: 1,
    three: 1,
    four: 0,
    passed: 0,
    next: 0,
  });
  expect(play(src).ran).toMatchObject({ always: 1, failed: 0, three: 0, passed: 1, next: 1 });
  const { p } = play("a >> b >> c\nlong\n[] >> clean", { a: "1" });
  expect(p.frames.findIndex((f) => f.set.clean)).toBeGreaterThanOrEqual(
    p.frames.findIndex((f) => f.set.long?.state === "pass"),
  );
  expect(play("a\n[] >> clean", { a: "2", clean: "9" }).code).toBe(2);
  expect(play("a\n[] >> clean", { clean: "9" }).code).toBe(9);
  expect(play("a\n! >> tell >> 5", { a: "2" }).code).toBe(5);
  expect(play("a\n! >> tell >> 0", { a: "2" }).code).toBe(0);
});
test("groups, counts and codes", () => {
  const votes = (s: string, e: Record<string, string>) =>
    play(`{a b c}${s} >> yes\n!{a b c}${s} >> no`, e).ran;
  expect(votes("", {})).toMatchObject({ yes: 1, no: 0 });
  expect(votes("", { a: "1" })).toMatchObject({ yes: 0, no: 1 });
  expect(votes(" > 1", { a: "1" })).toMatchObject({ yes: 1, no: 0 });
  expect(votes(" >= 2", { a: "1", b: "1" })).toMatchObject({ yes: 0, no: 1 });
  expect(play("{!a !b} >> c", { a: "1" }).ran.c).toBe(0);
  expect(play("{a[] b[]} >> c", { a: "1" }).ran.c).toBe(1);
  expect(play("a[2] >> x\na[0 3] >> y\na[] >> z", { a: "3" }).ran).toMatchObject({
    x: 0,
    y: 1,
    z: 1,
  });
  expect(play("s >> {a b c} > 1 >> d", { a: "1" }).ran.d).toBe(1);
  expect(play("a >> c\nb >> c").ran.c).toBe(1);
  expect(play("both = {a b}\nboth { tries = 2 }\nboth >> c", { b: "1, 0" }).ran).toEqual({
    both: 2,
    a: 2,
    b: 2,
    c: 1,
  });
});
test("a chain lets what's running finish before it's tried again", () => {
  const g = G.sketch("w = p >> {t l}\nw { tries = 2 }\nw >> done");
  let p = G.fresh();
  const names = (as: G.Attempt[]) => as.map((a) => a.job);
  const end = (n: string, code = 0) => {
    p = JSON.parse(JSON.stringify(p)); // it can be saved at any point
    return names(G.advance(g, p, [finish(G.current(p, n)!, code)]));
  };
  expect(names(G.advance(g, p))).toEqual(["p"]);
  expect(end("p")).toEqual(["t", "l"]);
  expect(end("t", 1)).toEqual([]);
  expect(end("l")).toEqual(["p"]);
  expect(G.states(g, p)).toMatchObject({ w: "running", p: "running", t: "waiting", l: "waiting" });
  expect(end("p")).toEqual(["t", "l"]);
  expect(end("l")).toEqual([]);
  expect(end("t")).toEqual(["done"]);
});
test("part of a run can be forgotten and run again", () => {
  const r = play(CI, { check_ci: "1", test: "1" });
  G.forget(r.g, r.p, ["test"]); // means the chain it's in
  G.advance(r.g, r.p);
  while (!G.finished(r.g, r.p)) turn(r.g, r.p, {});
  expect(G.verdict(r.g, r.p).code).toBe(0);
  const count = (n: string) => G.tries(r.p, n).length;
  expect(["check_ci", "fix", "merge", "tell_me", "cleanup"].map(count)).toEqual([1, 4, 1, 1, 2]);
});

let seed = 20261225;
const R = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >> 12) % n;
const pick = <T>(a: T[]) => a[R(a.length)];
test("random graphs, with jobs ending in any order, always finish and keep the rules", () => {
  let [again, numbers, chains] = [0, 0, 0];
  for (let i = 0; i < 10000; i++) {
    const T = ["a", "b", "c", "d", "e", "f", "g", "h"].slice(0, 3 + R(6));
    const cut = R(3) ? 2 + R(T.length - 2) : 0; // the first few may be a chain
    const top = [...(cut ? ["w"] : []), ...T.slice(cut)];
    const inner = T.slice(0, cut).map((n, k) =>
      k && k < cut - 1 ? pick([n, "!" + n, n + "[]"]) : n,
    );
    const src = cut ? [`w = ${inner.join(" >> ")}${R(3) ? "" : ` >> ${pick([0, 3])}`}`] : [];
    const one = (n: string) => pick([n, n, "!" + n, `${n}[2]`, `${n}[]`, `${n}[0 1]`]);
    top.slice(1).forEach((n, k) => {
      const before = top.slice(0, k + 1);
      const group = (size: number, plain = false) => {
        const pool = [...before];
        return Array.from({ length: size }, () => {
          const [name] = pool.splice(R(pool.length), 1);
          return plain ? name : one(name);
        }).join(" ");
      };
      const choices = [() => one(pick(before))];
      if (before.length >= 2)
        choices.push(
          () => "{" + group(2) + "}",
          () => "!{" + group(2, true) + "}",
        );
      if (before.length >= 3) choices.push(() => "{" + group(3) + "} > 1");
      const side = pick(choices);
      for (let x = R(3); x; x--)
        src.push(`${side()} >> ${n}${R(3) ? "" : ` >> ${pick([0, 3, 4])}`}`);
      if (!src.some((l) => l.includes(n))) src.push(n);
    });
    if (!R(3)) src.push(`${pick(["", "!", "[]", "[3]"])} >> late${R(2) ? "" : " >> 5"}`);
    for (const n of [...T, ...(cut ? ["w"] : [])])
      if (!R(3)) src.push(`${n} { tries = ${2 + R(2)}${R(3) ? "" : ' backoff = "1m"'} }`);
    let g: G.Graph;
    try {
      g = G.sketch(src.join("\n"));
    } catch (e) {
      throw Error(`${(e as Error).message}\n${src.join("\n")}`);
    }
    let p = G.fresh();
    G.advance(g, p);
    const why = (m: string) =>
      Error(`${m}:\n${src.join("\n")}\n${p.frames.flatMap((f) => f.log).join("\n")}`);
    for (let k = 0; !G.finished(g, p); k++) {
      const go = G.active(g, p);
      if (k > 500 || !go.length) throw why("It never ends");
      const a = pick(go);
      if (a.state === "backoff") G.advance(g, p, [], [a]);
      else G.advance(g, p, [finish(a, pick([0, 0, 0, 1, 2]))]);
      p = JSON.parse(JSON.stringify(p));
    }
    for (const n of g.tasks) {
      const { tries, scope } = g.jobs.get(n)!;
      const ran = G.tries(p, n).length;
      if (ran > tries * (scope ? g.jobs.get(scope)!.tries : 1)) throw why(`${n} ran ${ran} times`);
      if (ran > 1) again++;
      if (g.jobs.get(n)!.holds && ran) chains++;
    }
    const { code } = G.verdict(g, p);
    const failed = g.tasks.some((n) => !g.jobs.get(n)!.scope && G.current(p, n)?.state === "fail");
    const reached = p.reached.filter((r) => !r.scope);
    if (reached.length) numbers++;
    if (code && !failed && !reached.some((r) => r.end)) throw why("It failed for no reason");
    if (!code && failed && !reached.length && !p.over?.caught) {
      const caught = new Set(g.tasks.flatMap((n) => G.current(p, n)?.catches ?? []));
      for (const n of g.tasks) {
        const a = G.current(p, n);
        if (!g.jobs.get(n)!.scope && a?.state === "fail" && !caught.has(a.id))
          throw why("It hid a failure");
      }
    }
    G.mermaid(g, p);
    G.mermaid(g, p, { detail: true, replay: false });
  }
  console.log(`${again} jobs tried again, ${chains} chains, ${numbers} graphs reached a number`);
  expect(again).toBeGreaterThan(5000);
  expect(chains).toBeGreaterThan(5000);
  expect(numbers).toBeGreaterThan(2000);
});

test("questions", () => {
  const { g, p } = play(CI, { check_ci: "1" });
  const ask = (q: string) => {
    const v = G.query(g, q, G.codes(g, p));
    return v.yes ?? v.jobs.join(" ");
  };
  expect(
    ["!check_ci", "{test review}", "!test", "check_ci[1 2]", "tell_me[]", "!", "[]"].map(ask),
  ).toEqual([true, true, false, true, false, false, true]);
  expect(["fix.", ".fix", ":merge", "patch:"].map(ask)).toEqual([
    "merge",
    "check_ci",
    "fix check_ci",
    "test review",
  ]);
  expect(() => ask("nope")).toThrow("There's no job called nope");
  expect(() => ask("a >> b")).toThrow("one side of the arrow");
});
test("mistakes are explained", () => {
  for (const [src, says] of [
    ["a | b >> c", "a line for each"],
    ["*{a b} >> c", "drop the *"],
    ["{a & b} >> c", "use braces"],
    ["!(a b) >> c", "with braces"],
    ["a[risk < 4] >> b", "only holds exit codes"],
    ["a[pass] >> b", "only holds exit codes"],
    ["a[300] >> b", "0 to 255"],
    ["a >> 200", "0 to 125"],
    ["a >> b\n  >> c >>", "Line 2: Expected a job's name"],
    ["!a[3] >> b", "not both"],
    ["!!a >> b", "One ! is enough"],
    ["!{a !b} >> c", "use plain names"],
    ["{a {b c}} >> d", "can't hold another group"],
    ["{a b} > 2 >> c", "only 2"],
    ["{a b", "needs a closing }"],
    ["a >> !b", "does nothing"],
    ["a >> {b c d} > 1", "does nothing"],
    ["!a", "starts nothing"],
    ["3 >> a", "only end a line"],
    ["a >> [] >> b", "Expected a job's name or a number"],
    ["a >> 3 >> b", "Didn't expect >>"],
    ["a >> b >> a", "again = a >> b, with again { tries = 3 }"],
    ["!a >> a", "To retry it, use a { tries = 3 }"],
    ["a = 3", "Settings go in a block"],
    ['a = "x"\na = "y"', "Line 2: a already has a command"],
    ['a = "x"\na { run = "y" }', "a has two commands"],
    ['a = "x" >> b', "after the command"],
    ['w = a >> b\nw = "x"', "only takes tries, retry and backoff"],
    ["a[tries] = 3", "only holds exit codes"],
    ["a { rounds = 3 }", "no setting called rounds"],
    ["a { tries = 0 }", "1 or more"],
    ["a { tries = 1 }\na { tries = 2 }", "Line 2: a already has a block"],
    ['a { timeout = "10 parsecs" }', "A time is a number"],
    ['{ cron = "61 * * * *" }', "out of range"],
    ['a { backoff = often "1s" }', "exponential or linear"],
    ["w = a", "at least two jobs"],
    ["w = [] >> a", "has to start with a job"],
    ["w = a >> b\nw = c >> d", "named twice"],
    ["w = a >> b\nv = b >> c", "already inside w"],
    ["w = a >> b\nv = w >> c", "is a named chain too"],
    ["w = a >> w", "can't hold itself"],
    ["w = a >> b\nb >> c", "b is inside w, so use w here"],
    ['w = a >> b\nw { run = "x" }', "only takes tries, retry and backoff"],
  ])
    expect(() => G.load(src)).toThrow(says);
});
test("a command can be written on its own", () => {
  const { jobs } = G.load('a >> b\na = "x >> y"\na { tries = 2 }\nb { run = "z" }\nc = "alone"');
  expect(jobs.get("a")).toMatchObject({ run: "x >> y", tries: 2 });
  expect([jobs.get("b")!.run, jobs.get("c")!.run]).toEqual(["z", "alone"]);
});
test("the graphs in this folder load", () => {
  for (const f of readdirSync(".").filter((f) => f.endsWith(".graph")))
    G.load(readFileSync(f, "utf8"));
});
test("times", () => {
  const p = (how: "fixed" | "linear" | "exponential", most?: string) =>
    [2, 3, 4].map((k) => pause({ how, first: "0.1s", most }, k)).join(" ");
  expect([p("fixed"), p("linear"), p("exponential", "0.3s")]).toEqual([
    "0.1s 0.1s 0.1s",
    "0.1s 0.2s 0.3s",
    "0.1s 0.2s 0.3s",
  ]);
  expect(pause({ how: "fixed", first: "1m" }, 1)).toBe("");
  const c = cron("*/15 9-17 * * 1-5");
  expect([
    c(new Date(2026, 11, 25, 9, 30)),
    c(new Date(2026, 11, 26, 9, 30)),
    c(new Date(2026, 11, 25, 9, 31)),
  ]).toEqual([true, false, false]);
});
test("the chart says what happened on each try", () => {
  const { g, p } = play(CI, { check_ci: "1", test: "1, 0" });
  G.tries(p, "test")[0].said = 'want "<b>" | got [1]';
  const s = G.mermaid(g, p, { detail: true, replay: false });
  expect(s).toContain(
    "test<br/>1. fail, exit 1<br/>want #34;#60;b#62;#34; #124; got #91;1#93;<br/>2. pass",
  );
  expect(s).toContain('subgraph fix["fix, try 2, pass"]');
  expect(s).toContain("tell_me<br/>never ran");
  expect(s).not.toContain("run:");
  expect(G.mermaid(g, p)).toContain('test: "3 running, 4 fail exit 1, 5 running, 6 pass"');
});

test("strict compilation rejects missing commands, repeated votes and invalid settings", () => {
  for (const [src, error] of [
    [
      'check >> publish\ncheck = "exit 1"\npublsih = "echo published"',
      "Line 1: publish has no command",
    ],
    ['a = "  "', "no command"],
    ["{a a b} >= 2 >> c", "appears twice"],
    ["{a[1] a[2]} >> b", "appears twice"],
    ['{ cron = "0 12-9 * * *" }', "out of range"],
    ['x { cron = "0 6 * * *" }', "opening"],
    ['x { watch = "*.csv" }', "opening"],
    ['{ cron = "0 6 * * *" watch = "*.csv" }', "either"],
    ['a = "true"\n{ tries = 2 }', "opening"],
    ['{ tries = 2 }\n{ timeout = "3s" }', "opening"],
    ["x { retry = [] }", "at least one"],
    ["x { retry = [0] }", "1 to 255"],
    ["x { retry = [256] }", "1 to 255"],
    ["x { retry = [1 1] }", "Duplicate retry"],
    ["x >> y@last", "cannot be a target"],
    ["x@0 >> y", "Use @last"],
    ["x@bogus >> y", "Use @last"],
    ['missing@last >> a\na = "true"', "no job called missing"],
  ])
    expect(() => G.load(src)).toThrow(error);
  expect(G.load('{a b} >> c\na = "true"\nb = "true"\nc = "true"').tasks).toEqual(["a", "b", "c"]);
});

test("opening defaults apply to commands, with local overrides and separate chain retries", () => {
  const src =
    '{ watch = "inbox/*.csv" tries = 3 retry = [7 124] timeout = "5s" }\nw = a >> b\nb { tries = 2 retry = [8] timeout = "1s" }';
  const { g, ran, code } = play(src, { a: "7,124,0", b: "7,0" });
  expect(g.settings.watch).toBe("inbox/*.csv");
  expect(g.jobs.get("w")!.tries).toBe(1);
  expect(g.jobs.get("a")!.timeout).toBe("5s");
  expect(g.jobs.get("b")!.timeout).toBe("1s");
  expect(ran).toEqual({ a: 3, b: 1, w: 1 });
  expect(code).toBe(7);
  const chain = "w = a >> b\nw { tries = 3 retry = [9] }";
  expect(play(chain, { b: "9,1,0" }).ran).toEqual({ w: 2, a: 2, b: 2 });
});

test("explicit matches catch the detector's code, leaving the test's own result", () => {
  const src = "python = changed[1] >> tests\npython >> deploy";
  for (const [changed, tests, code, runs] of [
    [0, 7, 0, 0],
    [1, 0, 0, 1],
    [1, 7, 7, 1],
    [2, 0, 2, 0],
  ]) {
    const r = play(src, { changed: String(changed), tests: String(tests) });
    expect([r.code, r.ran.tests, r.ran.deploy]).toEqual([code, runs, Number(!code)]);
    expect(G.codes(r.g, r.p).changed).toBe(changed);
  }
  const r = play("a[0 3] >> b\n!a >> alert\na[] >> log\n! >> failed", { a: "3" });
  expect(r.code).toBe(0);
  expect(r.ran).toMatchObject({ b: 1, alert: 1, log: 1, failed: 0 });
  expect(G.query(r.g, "!a", G.codes(r.g, r.p)).yes).toBe(true);
});

test("only a fired edge catches its directly matched failures", () => {
  expect(play("{a[1] b} >> c", { a: "1", b: "7" }).code).toBe(1);
  expect(play("{a[1] b[]} >> c", { a: "1", b: "7" }).code).toBe(7);
  expect(play("{a[1] b[7]} >> c", { a: "1", b: "7" }).code).toBe(0);
  expect(play("!a >> b\nb[7] >> c", { a: "1", b: "7" }).code).toBe(1);
  expect(play("b >> c\na[1] >> c", { a: "1" }).code).toBe(1);
  expect(play("a[1] >> b\nother", { a: "1", other: "5" }).code).toBe(5);
  expect(play("a[1] >> b >> 124", { a: "1", b: "7" }).code).toBe(7);
  expect(play("a[124] >> b >> 124", { a: "124" }).code).toBe(124);
  expect(play("a[1] >> 3", { a: "1" }).code).toBe(3);
  expect(play("a[1] >> 0", { a: "1" }).code).toBe(0);
});

test("whole-graph catches preserve the main result for other handlers", () => {
  const joined = "a\n[] >> audit\n{a[3] audit} >> recover";
  expect(play(joined, { a: "3" }).code).toBe(0);
  expect(play(joined, { a: "3", recover: "7" }).code).toBe(7);
  expect(play(joined, { a: "3", audit: "8" }).code).toBe(3);
  const src = "a\n[3] >> handle\n! >> notify";
  const r = play(src, { a: "3" });
  expect(r.ran.notify).toBe(1);
  expect(r.code).toBe(0);
  expect(play(src, { a: "3", handle: "7" }).code).toBe(7);
  expect(play(src, { a: "4" }).code).toBe(4);
  expect(play("a\n[3] >> handle >> 3", { a: "3" }).code).toBe(3);
});

test("retry and replay preserve only the catches that remain active", () => {
  const src = "a[1] >> b\na { tries = 2 }\nb { tries = 2 }";
  expect(play(src, { a: "1,0" }).ran.b).toBe(0);
  expect(play(src, { a: "1", b: "7,0" }).code).toBe(0);
  expect(play(src, { a: "1", b: "7" }).code).toBe(7);
  const r = play("{a[1] b} >> c", { a: "1" });
  const p = JSON.parse(JSON.stringify(r.p));
  expect(G.verdict(r.g, p).code).toBe(0);
  G.forget(r.g, p, ["b"]);
  G.advance(r.g, p);
  turn(r.g, p, { b: "7" });
  expect(G.verdict(r.g, p).lost).toEqual(["a", "b"]);
});

test("bare @ does not consume the next term or double count @last", () => {
  const g = G.load('{a@ a} >> b\na = "true"\nb = "true"');
  expect(g.history).toEqual(["a@last"]);
  expect(G.query(g, "{a @}", { a: 0 }, (ref) => (ref === "@last" ? 0 : 1)).yes).toBe(true);
  expect(G.query(g, "a[]@", {}, () => undefined).yes).toBe(false);
  expect(G.query(g, "!a@", {}, () => undefined).yes).toBe(false);
  expect(() => G.query(g, "{a@ a@last}", {}, () => 0)).toThrow("appears twice");
});

test("a quorum catches only participants present when the target started", () => {
  const g = G.sketch("{a[1] b[2] c[3]} >= 2 >> done");
  const p = G.fresh();
  G.advance(g, p);
  for (const [n, code] of [
    ["a", 1],
    ["b", 2],
    ["c", 3],
    ["done", 0],
  ] as const)
    G.advance(g, p, [finish(G.current(p, n)!, code)]);
  expect(G.verdict(g, p).lost).toEqual(["c"]);
});

test("historical matches cannot catch today's exit", () => {
  const g = G.load('a[1]@ >> b\na = "exit 1"\nb = "true"');
  const p = G.fresh();
  p.history = { "a@last": 1 };
  G.advance(g, p);
  turn(g, p, { a: "1" });
  expect(G.verdict(g, p).lost).toEqual(["a"]);
  expect(G.current(p, "b")?.state).toBe("pass");
});

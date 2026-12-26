import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "../src/cli.ts"),
  bin = process.env.GRAPH_BIN ? [process.env.GRAPH_BIN] : [process.execPath, CLI];
let dir = "";
const kids: Bun.Subprocess[] = [];
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "graph-"));
  cpSync(join(import.meta.dir, "../ci.graph"), join(dir, "ci.graph"));
  cpSync(join(import.meta.dir, "../tasks"), join(dir, "tasks"), { recursive: true });
});
afterAll(() => {
  for (const k of kids) k.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});
const put = (f: string, s: string) => writeFileSync(join(dir, f), s),
  read = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "");
const spawn = (args: string[], env = {}) => {
  const p = Bun.spawn([...bin, ...args], {
    cwd: dir,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  kids.push(p);
  return p;
};
async function go(args: string[], env = {}) {
  const p = spawn(args, env),
    out = await new Response(p.stdout).text(),
    err = await new Response(p.stderr).text();
  return { out, err, code: await p.exited };
}
const last = (g: string) => {
  const h = join(dir, "runs", g);
  return JSON.parse(readFileSync(join(h, readdirSync(h).sort().at(-1)!, "state.json"), "utf8"));
};
const until = async (f: () => boolean, ms = 8000) => {
  const t = Date.now();
  while (!f()) {
    if (Date.now() - t > ms) throw Error("took too long");
    await Bun.sleep(40);
  }
};

// How often patch ran, how merge and tell_me ended, and the graph's own code.
const ENDS: Record<string, [number, string, string, number]> = {
  healthy: [0, "", "", 0],
  fixed: [1, "pass", "", 0],
  tests_fail_once: [2, "pass", "", 0],
  rejected_once: [2, "pass", "", 0],
  long_road: [3, "pass", "", 0],
  always_rejected: [3, "", "pass", 1],
  tests_never_pass: [3, "", "pass", 1],
  risky: [3, "", "pass", 1],
  reviewer_crashes: [3, "", "pass", 1],
  merge_conflict: [1, "fail", "pass", 1],
  gh_down: [0, "", "pass", 2],
  patch_hangs: [3, "", "pass", 124],
};
const tries = (r: any, n: string) => r.progress.attempts.filter((a: any) => a.job === n);
const ended = (r: any, n: string) => tries(r, n).at(-1)?.state ?? "";
for (const [name, [patch, merge, tell, code]] of Object.entries(ENDS))
  test(`ci: ${name}`, async () => {
    const out = await go(["run", "ci.graph", "--for", name, "--quiet"], { SCENARIO: name });
    const r = last("ci");
    expect([
      tries(r, "patch").length,
      ended(r, "merge"),
      ended(r, "tell_me"),
      r.code,
      out.code,
    ]).toEqual([patch, merge, tell, code, code]);
    for (const f of ["run.svg", "replay.svg", "run.mmd", "replay.mmd"])
      expect(existsSync(join(r.dir, f))).toBe(true);
  }, 30000);

test("questions about runs, and their charts", async () => {
  const ask = async (q: string, f: string) => {
    const r = await go(["ask", "ci.graph", q, "--for", f]);
    return [r.code, r.out.trim().replace(/ +/g, " ")];
  };
  expect(await ask("!patch", "patch_hangs")).toEqual([
    0,
    expect.stringMatching(/^yes\n patch fail, exit 124, [\d.]+s: stopped after 5s$/),
  ]);
  expect(await ask("merge", "patch_hangs")).toEqual([1, "no\n merge never ran"]);
  expect(await ask("[2]", "gh_down")).toEqual([
    0,
    expect.stringContaining("the graph: Ended with 2: check_ci failed"),
  ]);
  expect((await go(["ask", "ci.graph", "nope"])).err).toContain("There's no job called nope");
  const chart = (await go(["chart", "ci.graph", "--for", "tests_fail_once"])).out;
  expect(chart).toMatch(/test\["test<br\/>1\. fail, exit 1, \d+ms<br\/>FAILED test#95;totals/);
  expect(chart).toMatch(/<br\/>2\. pass, \d+ms<br\/>12 passed/);
  expect(chart).toContain('subgraph fix["fix, try 2, pass');
  expect((await go(["chart", "ci.graph", "--for", "tests_fail_once", "--replay"])).out).toContain(
    "runEdges:",
  );
}, 20000);

test("part of a run can be run again", async () => {
  const again = await go(["again", "ci.graph", "merge", "--for", "merge_conflict"], {
    SCENARIO: "fixed",
  });
  expect(again.code).toBe(0);
  expect(again.out).toContain("Ended with 0");
  expect(again.out).not.toContain("patch running");
  const all = await go(["again", "ci.graph", "!", "--for", "gh_down"], { SCENARIO: "fixed" });
  expect(all.out).toContain("merge pass");
  expect(all.code).toBe(0);
  expect((await go(["again", "ci.graph", "!merge", "--for", "fixed"])).err).toContain(
    "nothing to run again",
  );
}, 20000);

test("a killed runner leaves nothing behind after a resume", async () => {
  put(
    "k.graph",
    'w = a >> b\nw >> c\nb = "true"\nc = "true"\na { run = "echo start >> k.txt; sleep 2; echo end >> k.txt" }',
  );
  const p = spawn(["run", "k.graph", "--quiet"]);
  await until(() => read("k.txt").includes("start"));
  expect(last("k").pids.a.pid).toBeGreaterThan(0);
  p.kill("SIGKILL");
  await p.exited;
  expect((await go(["resume", "k.graph"])).out).toContain("Stopped a, left over");
  expect(read("k.txt").trim().split("\n")).toEqual(["start", "start", "end"]);
  expect(ended(last("k"), "c")).toBe("pass");
  expect((await go(["resume", "k.graph"])).err).toContain("already finished");
}, 20000);

test("Ctrl-C stops the jobs, and the run can be resumed", async () => {
  put(
    "s.graph",
    'a >> b\nb = "true"\na { run = "echo start >> s.txt; sleep 1; echo end >> s.txt" }',
  );
  const p = spawn(["run", "s.graph", "--quiet"]);
  await until(() => read("s.txt").includes("start"));
  p.kill("SIGINT");
  expect(await p.exited).toBe(130);
  await Bun.sleep(1200);
  expect(read("s.txt").trim()).toBe("start");
  expect(last("s").done).toBe("stopped");
  expect((await go(["resume", "s.graph"])).code).toBe(0);
}, 20000);

test("jobs run side by side, and one that ends early moves on alone", async () => {
  put(
    "p.graph",
    'a >> x\n{a b} >> y\ny = "true"\na { run = "sleep 0.2" }\nb { run = "sleep 1" }\nx { run = "sleep 0.1" }',
  );
  await go(["run", "p.graph"]);
  const r = last("p");
  const t = (n: string) => tries(r, n)[0];
  expect(t("x").ended).toBeLessThan(t("b").ended);
  expect(t("y").began).toBeGreaterThanOrEqual(t("b").ended);
  expect(r.ended - r.started).toBeLessThan(1900);
}, 20000);

test("backoff really waits, for a job and for a chain", async () => {
  put("b.graph", 'a {\n  run = "exit 7"\n  tries = 4\n  backoff = exponential "0.2s" "0.5s"\n}');
  const r = await go(["run", "b.graph"]);
  const as = tries(last("b"), "a");
  const gaps = as.slice(1).map((a: any, i: number) => a.began - as[i].ended);
  expect([...r.out.matchAll(/waits (\S+)/g)].map((m) => m[1])).toEqual(["0.2s", "0.4s", "0.5s"]);
  [200, 400, 500].forEach((ms, i) => {
    expect(gaps[i]).toBeGreaterThanOrEqual(ms - 5);
    expect(gaps[i]).toBeLessThan(ms + 400);
  });
  expect(r.code).toBe(7);
  put(
    "c.graph",
    'w = a >> b\na = "true"\nw { tries = 2 backoff = "0.3s" }\nb { run = "exit $((2 - CHAIN_TRY))" }',
  );
  expect((await go(["run", "c.graph"])).code).toBe(0);
  const [first, second] = [tries(last("c"), "b")[0], tries(last("c"), "a")[1]];
  expect(second.began - first.ended).toBeGreaterThanOrEqual(295);
}, 20000);

test("what a job gets, says and leaves", async () => {
  put(
    "w.graph",
    `a {\n  run = "echo try $TRY of $TRIES for $RUN_FOR in $JOB; echo oops >&2; exit $((2 - TRY))"\n  tries = 2\n}\nk { run = "kill -9 $$" }\nk[137] >> c >> 0\nc = "true"`,
  );
  expect((await go(["run", "w.graph", "--for", "me"])).code).toBe(0);
  const r = last("w");
  expect(readFileSync(join(r.dir, "a.1.log"), "utf8")).toContain("try 1 of 2 for me in a");
  expect(readFileSync(join(r.dir, "a.log"), "utf8")).toContain("try 2 of 2");
  expect(ended(r, "c")).toBe("pass");
}, 20000);

test("a failure is summed up by its first error, a pass by its last line", async () => {
  put(
    "e.graph",
    'a { run = "echo 0 errors so far; echo error: no such column; echo 3 checks ran; exit 1" }\n!a >> b\nb { run = "echo error handled; echo done" }',
  );
  await go(["run", "e.graph"]);
  const r = last("e");
  expect([tries(r, "a")[0].said, tries(r, "b")[0].said]).toEqual(["error: no such column", "done"]);
}, 20000);

test("a graph can be a job in another graph", async () => {
  const grpl = bin.join(" ");
  put(
    "child.graph",
    '!deploy >> rollback >> 3\nrollback = "true"\ndeploy { run = "sleep 3; echo late >> late.txt; exit 1" }',
  );
  put(
    "parent.graph",
    `release { run = "${grpl} run child.graph --quiet --set deploy=1" }\nrelease[3] >> ticket >> 0\nticket = "true"`,
  );
  expect((await go(["run", "parent.graph"])).code).toBe(0);
  expect(ended(last("parent"), "ticket")).toBe("pass");
  // Out of time, it's asked to stop, so its own jobs stop too.
  put(
    "late.graph",
    `release {\n  run = "${grpl} run child.graph --quiet"\n  timeout = "1500ms"\n}`,
  );
  expect((await go(["run", "late.graph"])).code).toBe(124);
  await Bun.sleep(2500);
  expect(read("late.txt")).toBe("");
  put(
    "deaf.graph",
    `a {\n  run = "trap '' TERM; sleep 60 & while true; do wait; done"\n  timeout = "200ms"\n}`,
  );
  expect((await go(["run", "deaf.graph"])).code).toBe(124); // and made to, if it won't
}, 30000);

test("--set ends jobs without running them", async () => {
  const r = await go([
    "run",
    "ci.graph",
    "--set",
    "check_ci=1",
    "--set",
    "patch=0",
    "--set",
    "test=1,0",
    "--set",
    "review=0",
    "--set",
    "merge=0",
  ]);
  expect(r.code).toBe(0);
  expect(tries(last("ci"), "test").length).toBe(2);
  expect((await go(["run", "ci.graph", "--set", "test=approve"])).err).toContain("not approve");
  expect((await go(["run", "ci.graph", "--set", "fix=1"])).err).toContain("named chain");
}, 20000);

test("bad input is explained, and ends with 2", async () => {
  put("bad.graph", 'a >> b\na { backoff = often "1s" }');
  const bad = await go(["run", "bad.graph"]);
  expect([bad.code, bad.err]).toEqual([2, expect.stringContaining("Line 2: backoff can be")]);
  expect((await go(["dance", "ci.graph"])).err).toContain('no command "dance"');
  expect((await go(["run", "gone.graph"])).err).toContain("gone.graph");
}, 20000);

test("the daemon starts, resumes and shows runs, and can be restarted mid-run", async () => {
  mkdirSync(join(dir, "d/inbox"), { recursive: true });
  put(
    "d/w.graph",
    '{ watch = "inbox/*.csv" }\nread >> store\nstore = "true"\nread {\n  run = "sleep 1.5; cat \\"$RUN_FOR\\""\n}',
  );
  put("d/broken.graph", "a >>");
  put("d/inbox/one.csv", "7\n");
  const port = "45" + String(100 + (process.pid % 800)),
    url = `http://localhost:${port}`,
    w = () =>
      existsSync(join(dir, "d/runs/w"))
        ? readdirSync(join(dir, "d/runs/w"))
            .sort()
            .flatMap((x) => {
              try {
                return [JSON.parse(readFileSync(join(dir, "d/runs/w", x, "state.json"), "utf8"))];
              } catch {
                return [];
              }
            })
        : [];
  let d = spawn(["serve", "d", "--port", port]);
  await until(() => w().some((r) => r.progress.attempts[0]?.state === "running"));
  d.kill("SIGKILL");
  await d.exited; // the run carries on without it
  await until(() => w()[0]?.done === "pass");
  expect(w()[0].progress.attempts[0].said).toBe("7");
  const cut = w()[0];
  cut.done = "";
  cut.started -= 10000;
  Object.assign(cut.progress.attempts[1], { state: "running", ended: undefined });
  writeFileSync(join(cut.dir, "state.json"), JSON.stringify(cut)); // as if cut short
  d = spawn(["serve", "d", "--port", port]);
  await until(() => w()[0]?.done === "pass");
  expect(w().length).toBe(1);
  put("d/inbox/one.csv", "changed under the same filename");
  put("d/inbox/two.csv", "8\n");
  put("d/inbox/z.csv", "9\n");
  await until(() => w().length === 3 && w().every((r) => r.done === "pass"), 15000);
  expect(w()[2].started).toBeGreaterThanOrEqual(w()[1].ended); // one at a time
  const list = (await (await fetch(url + "/api")).json()) as any[];
  expect(list.map((g) => [g.name, g.runs.length])).toEqual([
    ["broken", 0],
    ["w", 3],
  ]);
  expect(list[0].error).toContain("Line 1");
  expect(await (await fetch(url + "/api/w/1/svg?replay")).text()).toContain("<animate");
  expect(await (await fetch(url + "/api/w/2/read")).text()).toBe("8\n");
  expect((await fetch(url + "/api/w/1/..%2f..%2fstate.json")).status).toBeLessThan(500);
  expect(await (await fetch(url + "/api/w/1/..%2fstate")).text()).toBe("");
  expect((await fetch(url, { method: "POST" })).status).toBe(405);
  expect(
    (await fetch(`http://127.0.0.1:${port}/`, { headers: { host: "evil.example" } })).status,
  ).toBe(403);
}, 40000);

test("check and run compile before making files or running any job", async () => {
  put("typo.graph", 'check >> publish\ncheck = "exit 1"\npublsih = "touch published"');
  for (const verb of ["check", "run"]) {
    const r = await go([verb, "typo.graph"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("publish has no command");
  }
  put("typo.graph", 'publish = "touch published"');
  expect((await go(["check", "typo.graph"])).code).toBe(0);
  expect(existsSync(join(dir, "published"))).toBe(false);
  expect(existsSync(join(dir, "runs/typo"))).toBe(false);
});

test("historical predicates are read-only and fixed at run creation", async () => {
  put(
    "compare.graph",
    '{ tries = 2 retry = [7] }\n{!test@ test} >> recovered\ntest = "true"\nrecovered = "echo fixed"',
  );
  const run = (key: string, codes: string) =>
    go(["run", "compare.graph", "--for", key, "--set", "test=" + codes]);
  const ask = (q: string, ...args: string[]) => go(["ask", "compare.graph", q, ...args]);
  expect((await run("one", "3,0")).code).toBe(3);
  expect(tries(last("compare"), "test")).toHaveLength(1);
  expect(tries(last("compare"), "recovered")).toHaveLength(0);
  expect((await ask("!test@prev")).code).toBe(1);
  const second = await run("two", "7,0");
  expect(second.code).toBe(0);
  expect(second.err).not.toContain("No picture");
  expect(tries(last("compare"), "test")).toHaveLength(2);
  expect(tries(last("compare"), "recovered")).toHaveLength(1);
  expect((await ask("{!test@prev test@last}")).code).toBe(0);
  expect((await ask("test@1[3]")).out).toContain("run 1");
  expect((await ask("test[3]@last", "--for", "one")).code).toBe(0);
  expect((await ask("!@1")).code).toBe(0);
  expect((await ask("@last")).code).toBe(0);
  expect((await ask("@")).code).toBe(0);
  expect((await ask("{!test@prev test@}")).code).toBe(0);
  expect((await ask("test[3]@", "--for", "one")).code).toBe(0);
  expect((await ask("!@", "--for", "one")).code).toBe(0);
  expect((await ask("recovered[]@")).code).toBe(0);
  expect((await ask("recovered@1[]")).code).toBe(1);
  expect((await ask("test@yesterday")).code).toBe(2);
  expect((await go(["again", "compare.graph", "test"])).code).toBe(0);
  expect(tries(last("compare"), "recovered")).toHaveLength(2);
}, 20000);

test("again keeps simulations and refuses a changed graph", async () => {
  put("plan.graph", 'a >> b\na = "true"\nb = "touch posted"');
  await go(["run", "plan.graph", "--set", "b=0"]);
  expect((await go(["again", "plan.graph", "a"])).code).toBe(0);
  expect(existsSync(join(dir, "posted"))).toBe(false);
  put("plan.graph", 'a >> approve >> b\na = "true"\napprove = "false"\nb = "touch posted"');
  expect((await go(["again", "plan.graph", "a"])).err).toContain("Graph changed");
});

test("questions see the final verdict and parallel retries hide temporary failures", async () => {
  put(
    "final.graph",
    'a = "true"\nb { run = "false" tries = 2 }\n!b >> alert\nalert = "true"\n[] >> clean\nclean = "exit 7"',
  );
  expect((await go(["run", "final.graph", "--set", "a=0", "--set", "b=1,0"])).code).toBe(7);
  expect(tries(last("final"), "alert")).toHaveLength(0);
  expect((await go(["ask", "final.graph", "!"])).code).toBe(0);
  expect((await go(["again", "final.graph", "!", "--set", "clean=0"])).code).toBe(0);
});

test("again retries the failed handler, not the caught detector", async () => {
  put("catch.graph", 'detect[1] >> check\ndetect = "exit 1"\ncheck = "exit 7"');
  const goCatch = (...args: string[]) => go([args[0], "catch.graph", ...args.slice(1)]);
  expect((await goCatch("run")).code).toBe(7);
  expect((await goCatch("ask", "detect[1]@")).code).toBe(0);
  expect((await goCatch("ask", "[7]@")).code).toBe(0);
  expect((await goCatch("again", "!", "--set", "check=0")).code).toBe(0);
  expect(tries(last("catch"), "detect")).toHaveLength(1);
  expect(tries(last("catch"), "check")).toHaveLength(2);
  expect((await goCatch("ask", "detect[1]@")).code).toBe(0);
  expect((await goCatch("ask", "!@")).code).toBe(1);
}, 15000);

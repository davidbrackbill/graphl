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

const ENDS: Record<string, [number, string, string, string]> = {
  // how often patch ran, how merge and tell_me ended, and the run
  healthy: [0, "", "", "pass"],
  fixed: [1, "pass", "", "pass"],
  tests_fail_once: [2, "pass", "", "pass"],
  rejected_once: [2, "pass", "", "pass"],
  long_road: [3, "pass", "", "pass"],
  always_rejected: [3, "", "pass", "fail"],
  tests_never_pass: [3, "", "pass", "fail"],
  risky: [3, "", "pass", "fail"],
  reviewer_crashes: [3, "", "pass", "fail"],
  merge_conflict: [1, "fail", "pass", "pass"],
  patch_hangs: [1, "", "pass", "pass"],
};
const tries = (r: any, n: string) =>
    r.progress.attempts.filter((a: any) => a.job === n && !a.spent),
  ended = (r: any, n: string) => tries(r, n).at(-1)?.state ?? "";
for (const [name, [patch, merge, tell, done]] of Object.entries(ENDS))
  test(`ci: ${name}`, async () => {
    const { code } = await go(["run", "ci.graph", "--for", name, "--quiet"], { SCENARIO: name }),
      r = last("ci");
    expect([
      tries(r, "patch").length,
      ended(r, "merge"),
      ended(r, "tell_me"),
      r.done,
      code,
    ]).toEqual([patch, merge, tell, done, done === "pass" ? 0 : 1]);
    for (const f of ["run.svg", "replay.svg", "run.mmd", "replay.mmd"])
      expect(existsSync(join(r.dir, f))).toBe(true);
  }, 20000);

test("questions about runs, and their charts", async () => {
  const ask = async (q: string, f: string) => {
    const r = await go(["ask", "ci.graph", q, "--for", f]);
    return [r.code, r.out.trim().replace(/ +/g, " ")];
  };
  expect(await ask("!patch", "patch_hangs")).toEqual([
    0,
    expect.stringMatching(/^yes\n patch fail, exit 124, [\d.]+s: stopped after 5s$/),
  ]);
  expect(await ask("patch", "patch_hangs")).toEqual([1, expect.stringContaining("no")]);
  expect((await ask("review[verdict == approve]", "fixed"))[0]).toBe(0);
  expect((await go(["ask", "ci.graph", "nope"])).err).toContain("There's no job called nope");
  const chart = (await go(["chart", "ci.graph", "--for", "tests_fail_once"])).out;
  expect(chart).toMatch(/test\["test<br\/>1\. fail, exit 1, \d+ms<br\/>FAILED test#95;totals/);
  expect(chart).toMatch(/<br\/>2\. pass, \d+ms<br\/>12 passed/);
  expect((await go(["chart", "ci.graph", "--for", "tests_fail_once", "--replay"])).out).toContain(
    "runEdges:",
  );
}, 20000);

test("part of a run can be run again", async () => {
  await go(["again", "ci.graph", "!merge", "--for", "merge_conflict"], { SCENARIO: "fixed" });
  const r = JSON.parse(
    readFileSync(
      join(
        dir,
        "runs/ci",
        readdirSync(join(dir, "runs/ci"))
          .sort()
          .find((d) =>
            readFileSync(join(dir, "runs/ci", d, "state.json"), "utf8").includes(
              '"for": "merge_conflict"',
            ),
          )!,
        "state.json",
      ),
      "utf8",
    ),
  );
  expect([tries(r, "merge").map((a: any) => a.state), tries(r, "patch").length, r.done]).toEqual([
    ["fail", "pass"],
    1,
    "pass",
  ]);
  expect((await go(["again", "ci.graph", "!merge", "--for", "fixed"])).err).toContain(
    "nothing to run again",
  );
}, 20000);

test("a killed runner leaves nothing behind after a resume", async () => {
  put("k.graph", 'a >> b\na { run = "echo start >> k.txt; sleep 2; echo end >> k.txt" }');
  const p = spawn(["run", "k.graph", "--quiet"]);
  await until(() => read("k.txt").includes("start"));
  p.kill("SIGKILL");
  await p.exited;
  expect((await go(["resume", "k.graph"])).out).toContain("Stopped a, left over");
  expect(read("k.txt").trim().split("\n")).toEqual(["start", "start", "end"]);
  expect(ended(last("k"), "b")).toBe("pass");
  expect((await go(["resume", "k.graph"])).err).toContain("already finished");
}, 20000);

test("Ctrl-C stops the jobs, and the run can be resumed", async () => {
  put("s.graph", 'a >> b\na { run = "echo start >> s.txt; sleep 1; echo end >> s.txt" }');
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
    'a >> x\n{a b} >> y\na { run = "sleep 0.2" }\nb { run = "sleep 1" }\nx { run = "sleep 0.1" }',
  );
  await go(["run", "p.graph"]);
  const r = last("p"),
    t = (n: string) => tries(r, n)[0];
  expect(t("x").ended).toBeLessThan(t("b").ended);
  expect(t("y").began).toBeGreaterThanOrEqual(t("b").ended);
  expect(r.ended - r.started).toBeLessThan(1900);
}, 20000);

test("backoff really waits", async () => {
  put(
    "b.graph",
    '!a >> a\na {\n  run = "exit 7"\n  tries = 4\n  backoff = exponential "0.2s" "0.5s"\n}',
  );
  const r = await go(["run", "b.graph"]),
    as = tries(last("b"), "a"),
    gaps = as.slice(1).map((a: any, i: number) => a.began - as[i].ended);
  expect([...r.out.matchAll(/waits (\S+)/g)].map((m) => m[1])).toEqual(["0.2s", "0.4s", "0.5s"]);
  [200, 400, 500].forEach((ms, i) => {
    expect(gaps[i]).toBeGreaterThanOrEqual(ms - 5);
    expect(gaps[i]).toBeLessThan(ms + 400);
  });
  expect(r.code).toBe(1);
  expect(r.out).toContain("a ran out of tries");
}, 20000);

test("what a job gets, says and leaves", async () => {
  put(
    "w.graph",
    `!a >> a\na {\n  run = "echo try $TRY of $TRIES for $RUN_FOR in $JOB; echo oops >&2; echo '{\\"n\\": 3}'; exit $((2 - TRY))"\n  tries = 2\n}\na[n < 4] >> b\nk { run = "kill -9 $$" }\nk[137] >> c`,
  );
  await go(["run", "w.graph", "--for", "me"]);
  const r = last("w");
  expect(readFileSync(join(r.dir, "a.1.log"), "utf8")).toContain("try 1 of 2 for me in a");
  expect(readFileSync(join(r.dir, "a.log"), "utf8")).toContain("try 2 of 2");
  expect(JSON.parse(readFileSync(join(r.dir, "a.json"), "utf8"))).toEqual({ n: 3 });
  expect([ended(r, "b"), ended(r, "c"), r.done]).toEqual(["pass", "pass", "pass"]);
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
}, 20000);

test("bad input is explained", async () => {
  put("bad.graph", 'a >> b\na { backoff = often "1s" }');
  expect((await go(["run", "bad.graph"])).err).toContain("Line 2: backoff can be");
  expect((await go(["dance", "ci.graph"])).err).toContain('no command "dance"');
  expect((await go(["run", "gone.graph"])).err).toContain("gone.graph");
}, 20000);

test("the daemon starts, resumes and shows runs, and can be restarted mid-run", async () => {
  mkdirSync(join(dir, "d/inbox"), { recursive: true });
  put(
    "d/w.graph",
    'read >> store\nread {\n  run = "sleep 1.5; cat \\"$RUN_FOR\\""\n  watch = "inbox/*.csv"\n}',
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

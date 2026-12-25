import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "../src/cli.ts"), bin = process.env.GRAPH_BIN ? [process.env.GRAPH_BIN] : [process.execPath, CLI];
let dir = ""; const kids: Bun.Subprocess[] = [];
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "graph-")); cpSync(join(import.meta.dir, "../ci.graph"), join(dir, "ci.graph")); cpSync(join(import.meta.dir, "../tasks"), join(dir, "tasks"), { recursive: true }); });
afterAll(() => { for (const k of kids) k.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); });
const put = (f: string, s: string) => writeFileSync(join(dir, f), s), read = (f: string) => existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "";
const spawn = (args: string[], env = {}) => { const p = Bun.spawn([...bin, ...args], { cwd: dir, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" }); kids.push(p); return p; };
async function go(args: string[], env = {}) { const p = spawn(args, env), out = await new Response(p.stdout).text(), err = await new Response(p.stderr).text(); return { out, err, code: await p.exited }; }
const last = (g: string) => { const h = join(dir, "runs", g); return JSON.parse(readFileSync(join(h, readdirSync(h).sort().at(-1)!, "state.json"), "utf8")); };
const until = async (f: () => boolean, ms = 8000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw Error("took too long"); await Bun.sleep(40); } };

const ENDS: Record<string, [string, string, string]> = {          // how patch, merge and tell_me end
  healthy: ["skipped", "skipped", "skipped"], fixed: ["pass", "pass", "skipped"], tests_fail_once: ["pass,pass", "pass", "skipped"], rejected_once: ["pass,pass", "pass", "skipped"],
  long_road: ["pass,pass,pass", "pass", "skipped"], always_rejected: ["pass,pass,pass", "skipped", "pass"], tests_never_pass: ["pass,pass,pass", "skipped", "pass"], risky: ["pass", "skipped", "pass"],
  reviewer_crashes: ["pass", "skipped", "pass"], merge_conflict: ["pass", "fail", "pass"], gh_down: ["skipped", "skipped", "pass"], patch_hangs: ["fail", "skipped", "pass"],
};
for (const [name, [patch, merge, tell]] of Object.entries(ENDS)) test(`ci: ${name}`, async () => {
  await go(["run", "ci.graph", "--for", name, "--quiet"], { SCENARIO: name }); const r = last("ci");
  expect([r.history.patch.join(), r.state.merge, r.state.tell_me]).toEqual([patch, merge, tell]);
  expect(existsSync(join(r.dir, "run.svg"))).toBe(true);
}, 20000);

test("questions about runs", async () => {
  const ask = async (...a: string[]) => (await go(["ask", "ci.graph", ...a])).out.trim().replace(/ +/g, " ");
  expect(await ask("fail")).toBe('patch fail {"reason":"timeout"}');
  expect(await ask("fail - fail@last")).toContain("patch");
  expect(await ask('fail@"merge_conflict"')).toContain("merge fail");
  expect(await ask("review[verdict]@6")).toBe("review reject");
  expect((await go(["ask", "ci.graph", "fail@99"])).err).toContain("There's no run 99");
}, 20000);

test("part of a run can be run again", async () => {
  await go(["again", "ci.graph", "fail", "--for", "merge_conflict"], { SCENARIO: "fixed" });
  const out = (await go(["ask", "ci.graph", "merge", "--for", "merge_conflict"])).out; expect(out).toContain("pass");
}, 20000);

test("a killed runner leaves nothing behind after a resume", async () => {
  put("k.graph", 'a >> b\na = "echo start >> k.txt; sleep 2; echo end >> k.txt"');
  const p = spawn(["run", "k.graph", "--quiet"]); await until(() => read("k.txt").includes("start")); p.kill("SIGKILL"); await p.exited;
  expect((await go(["resume", "k.graph"])).out).toContain("Stopped a, left over"); expect(read("k.txt").trim().split("\n")).toEqual(["start", "start", "end"]);
}, 20000);

test("overlapping runs queue", async () => {
  put("o.graph", 'a >> b\na = "sleep 0.3; echo $RUN_FOR >> o.txt"\n{running waiting}@last == 0 >> a');
  const all = []; for (const i of ["1", "2", "3", "4", "5"]) { all.push(spawn(["run", "o.graph", "--for", i, "--quiet"]).exited); await until(() => existsSync(join(dir, "runs/o")) && readdirSync(join(dir, "runs/o")).length === +i); }
  expect(await Promise.all(all)).toEqual([0, 0, 0, 0, 0]); expect(read("o.txt").trim().split("\n")).toEqual(["1", "2", "3", "4", "5"]);
}, 20000);

test("backoff", async () => {
  for (const [b, waits] of [['"0.1s"', "0.1 0.1 0.1"], ['{linear "0.1s"}', "0.1 0.2 0.3"], ['{exponential "0.1s" "0.3s"}', "0.1 0.2 0.3"]]) {
    put("b.graph", `a[fail] >> a\na[rounds] = 4\na[backoff] = ${b}\na = "exit 1"`);
    expect([...(await go(["run", "b.graph"])).out.matchAll(/([\d.]+)s before/g)].map(m => m[1]).join(" ")).toBe(waits);
  }
}, 20000);

test("a failure's answer picks the path", async () => {
  put("f.graph", 'a[timeout] = "0.2s"\na = "sleep 5"\na[fail & reason == timeout] >> big\na[reason == exit & fail] >> look');
  await go(["run", "f.graph"]); expect(last("f").state).toMatchObject({ a: "fail", big: "pass", look: "skipped" });
}, 20000);

test("bad input is explained", async () => {
  put("bad.graph", 'a >> b\na[backoff] = {often "1s"}'); expect((await go(["run", "bad.graph"])).err).toContain("backoff is a time");
  put("bad.graph", 'a >> b\na[cron] = "61 * * * *"'); expect((await go(["run", "bad.graph"])).err).toContain("out of range");
  expect((await go(["again", "ci.graph", "nope"])).err).toContain('no task or name "nope"');
}, 20000);

test("the daemon starts, resumes and shows runs, and can be restarted mid-run", async () => {
  mkdirSync(join(dir, "d/inbox"), { recursive: true });
  put("d/w.graph", 'read >> store\nread = "sleep 1.5; cat \\"$RUN_FOR\\""\nread[watch] = "inbox/*.csv"'); put("d/broken.graph", "a >>"); put("d/inbox/one.csv", "7\n");
  const port = "45" + String(100 + (process.pid % 800)), url = `http://localhost:${port}`, w = () => existsSync(join(dir, "d/runs/w")) ? readdirSync(join(dir, "d/runs/w")).sort().flatMap(x => { try { return [JSON.parse(readFileSync(join(dir, "d/runs/w", x, "state.json"), "utf8"))]; } catch { return []; } }) : [];
  let d = spawn(["serve", "d", "--port", port]);
  await until(() => w().some(r => r.state.read === "running")); d.kill("SIGKILL"); await d.exited;       // the run carries on without it
  await until(() => w()[0]?.done === "pass"); expect(w()[0].value.read).toBe(7);
  const cut = w()[0]; cut.done = ""; cut.started -= 10000; cut.state.store = "running"; writeFileSync(join(cut.dir, "state.json"), JSON.stringify(cut));   // as if cut short
  d = spawn(["serve", "d", "--port", port]); await until(() => w()[0]?.done === "pass"); expect(w().length).toBe(1);
  put("d/inbox/two.csv", "8\n"); await until(() => w().length === 2 && w().every(r => r.done === "pass"), 10000);
  const list = await (await fetch(url + "/api")).json() as any[]; expect(list.map(g => [g.name, g.runs.length])).toEqual([["broken", 0], ["w", 2]]); expect(list[0].error).toContain("Line 1");
  expect(await (await fetch(url + "/api/w/1/svg?replay")).text()).toContain("<animate"); expect(await (await fetch(url + "/api/w/2/read")).text()).toBe("8\n");
  expect((await fetch(url + "/api/w/1/..%2f..%2fstate.json")).status).toBeLessThan(500); expect(await (await fetch(url + "/api/w/1/..%2fstate")).text()).toBe("");
  expect((await fetch(url, { method: "POST" })).status).toBe(405); expect((await fetch(`http://127.0.0.1:${port}/`, { headers: { host: "evil.example" } })).status).toBe(403);
}, 40000);

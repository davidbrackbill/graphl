// Stays on for a folder of graphs. Each run is its own process, so stopping or upgrading this never stops a run.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { picture } from "./chart.ts";
import { type Run, every, going, minute, past } from "./history.ts";
import { type Graph, load, states, told, tries } from "./index.ts";
import PAGE from "./page.html" with { type: "text" };
import { cron } from "./time.ts";

const self =
  Bun.main.includes("$bunfs") || Bun.main.includes("~BUN")
    ? [process.execPath]
    : [process.execPath, Bun.main];
const DAY = 864e5;

export function serve(where: string, port: number) {
  const root = resolve(where),
    asked = new Set<string>(),
    looked = new Map<string, number>(),
    warned = new Map<string, string>(),
    busy = new Map<string, Bun.Subprocess>(),
    began = Date.now();
  const say = (m: string) => console.log(`${minute(new Date())}  ${m}`);
  const files = () =>
    readdirSync(root)
      .filter((f) => f.endsWith(".graph"))
      .sort();
  function open(f: string): Graph | undefined {
    try {
      const g = load(readFileSync(join(root, f), "utf8"));
      warned.delete(f);
      return g;
    } catch (e) {
      const m = (e as Error).message;
      if (warned.get(f) !== m) {
        warned.set(f, m);
        say(`${f}: ${m}`);
      }
    }
  }
  function begin(command: string, f: string, what: string) {
    say(`${basename(f, ".graph")}: ${command} for ${what}`);
    const p = Bun.spawn([...self, command, join(root, f), "--for", what, "--quiet"], {
      cwd: root,
      detached: true,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    p.unref();
    busy.set(f, p);
  }
  function found(pattern: string): string[] {
    const dir = resolve(root, dirname(pattern)),
      re = new RegExp(
        "^" +
          basename(pattern)
            .replace(/[.+^${}()|[\]\\]/g, "\\$&")
            .replace(/\*/g, ".*")
            .replace(/\?/g, ".") +
          "$",
      );
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((x) => re.test(x))
      .map((x) => join(dir, x))
      .filter((x) => {
        const stat = statSync(x);
        return stat.isFile() && Date.now() - stat.mtimeMs > 1000;
      })
      .map((x) => relative(root, x))
      .sort(); // still being written? leave it a moment
  }
  // One run of a graph at a time. Whatever comes up meanwhile waits for the next look.
  function look() {
    for (const f of files()) {
      const g = open(f);
      if (!g || busy.get(f)?.exitCode === null) continue;
      const all = every(join(root, f)),
        runs = all.filter((r) => r.progress?.reached);
      if (runs.some(going)) continue;
      const known = new Set(all.map((r) => r.for)),
        fresh = (command: string, what: string, key = what) => {
          const k = `${f} ${command} ${key}`;
          if (asked.has(k)) return false;
          asked.add(k);
          begin(command, f, what);
          return true;
        };
      const cut = runs.find(
        (r) =>
          !r.done && Date.now() - r.started > 3000 && !asked.has(`${f} resume ${r.for}\n${r.dir}`),
      );
      if (cut && fresh("resume", cut.for, `${cut.for}\n${cut.dir}`)) continue;
      const { watch, cron: schedule } = g.settings;
      const file = watch && found(watch).find((x) => !known.has(x) && !asked.has(`${f} run ${x}`));
      if (file && fresh("run", file)) continue;
      if (!schedule) continue;
      const matches = cron(schedule);
      let last = 0,
        t = Math.max(looked.get(f) ?? all.at(-1)?.started ?? began, Date.now() - 40 * DAY);
      for (t = Math.floor(t / 6e4) * 6e4 + 6e4; t <= Date.now(); t += 6e4)
        if (matches(new Date(t))) last = t;
      looked.set(f, Date.now());
      if (last && !known.has(minute(new Date(last)))) fresh("run", minute(new Date(last))); // after a gap, only the latest time missed
    }
  }
  look();
  setInterval(() => {
    try {
      look();
    } catch (e) {
      say((e as Error).message);
    }
  }, 1000);

  const brief = (r: Run) => ({
    n: r.n,
    for: r.for,
    started: r.started,
    ended: r.ended,
    done: r.done || (going(r) ? "running" : "cut short"),
    code: r.code,
  });
  const json = (x: unknown, status = 200) => Response.json(x, { status });
  Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(q) {
      const url = new URL(q.url),
        [, api, name = "", n = "", what = ""] = url.pathname.split("/").map(decodeURIComponent);
      if (!["127.0.0.1", "localhost"].includes(url.hostname))
        return new Response("Only from this computer", { status: 403 });
      if (q.method !== "GET") return new Response("Read only", { status: 405 });
      if (url.pathname === "/")
        return new Response(PAGE as unknown as string, {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      if (api !== "api") return json("Not found", 404);
      if (!name)
        return json(
          files().map((f) => ({
            name: basename(f, ".graph"),
            error: (open(f), warned.get(f)),
            runs: past(join(root, f)).slice(-30).reverse().map(brief),
          })),
        );
      const f = files().find((f) => basename(f, ".graph") === name),
        g = f && open(f),
        r = f && past(join(root, f)).find((r) => r.n === +n);
      if (!g || !r) return json("Not found", 404);
      if (what === "svg")
        return new Response(await picture(g, r, url.searchParams.has("replay")), {
          headers: { "content-type": "image/svg+xml" },
        });
      if (what) {
        const log = join(r.dir, what + ".log");
        return new Response(
          g.jobs.has(what.replace(/\.\d+$/, "")) && existsSync(log) ? readFileSync(log) : "",
          { headers: { "content-type": "text/plain; charset=utf-8" } },
        );
      }
      return json({
        ...brief(r),
        jobs: g.tasks.map((n) => ({
          name: n,
          state: states(g, r.progress)[n],
          tries: tries(r.progress, n).map((a) => ({
            n: a.state === "backoff" || g.jobs.get(n)!.holds ? 0 : a.n,
            said: told(a).filter(Boolean).join(": "),
          })),
        })),
        key: r.progress.frames.length + (r.done || ""),
      });
    },
  });
  say(`Watching ${files().length} graphs in ${root}. See them at http://localhost:${port}`);
}

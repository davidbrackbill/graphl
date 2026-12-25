import { bad, lex, parser } from "./parse.ts";
import { cron, time } from "./time.ts";
import type { Edge, Graph, Job, Line, When } from "./types.ts";
import { jobsIn, parts, words } from "./when.ts";

const SETTINGS = ["run", "tries", "backoff", "timeout", "cron", "watch"];
const LENGTH = 'A time is a number and ms, s, m, h or d, such as "30s"';

/** Reads a program. Throws an error that starts with the line number. */
export function load(src: string): Graph {
  const p = parser(lex(src)),
    jobs = new Map<string, Job>(),
    lines: Line[] = [],
    blocks = new Set<string>();
  const job = (n: string) => {
    if (!jobs.has(n)) jobs.set(n, { tries: 1 });
    return jobs.get(n)!;
  };
  const text = (m: string) => {
    const v = p.need("text", m);
    return { v: String(v.v), line: v.line };
  };
  const length = (m: string) => {
    const v = text(m);
    if (!time(v.v)) bad(v, LENGTH);
    return v.v;
  };

  function block(n: string) {
    const set = job(n),
      had = new Set<string>();
    p.take("{");
    while (!p.take("}")) {
      const k = p.need("name", "Expected a setting"),
        what = String(k.v);
      if (!SETTINGS.includes(what))
        bad(
          k,
          `There's no setting called ${what}. A block takes ${SETTINGS.slice(0, -1).join(", ")} and ${SETTINGS.at(-1)}`,
        );
      if (had.has(what)) bad(k, `${n} sets ${what} twice`);
      had.add(what);
      p.need("=", "Expected =");
      if (what === "tries") {
        const v = p.need("number", "tries is a whole number, 1 or more");
        if (!Number.isInteger(v.v) || +v.v! < 1) bad(v, "tries is a whole number, 1 or more");
        set.tries = +v.v!;
      } else if (what === "backoff") {
        const how = p.take("name");
        if (how && !["exponential", "linear"].includes(String(how.v)))
          bad(how, "backoff can be exponential or linear, or just a time");
        const first = length('Write backoff = "1m", or linear "1m", or exponential "1m"');
        set.backoff = {
          how: (how?.v ?? "fixed") as "fixed",
          first,
          ...(how && p.at("text") ? { most: length(LENGTH) } : {}),
        };
      } else if (what === "timeout")
        set.timeout = length('timeout needs a time in quotes, such as "10m"');
      else {
        const v = text(`${what} needs text in quotes`);
        if (what === "cron")
          try {
            cron(v.v);
          } catch (e) {
            bad(v, (e as Error).message);
          }
        set[what as "run" | "cron" | "watch"] = v.v;
      }
      p.take(",");
    }
  }

  while (!p.at("end")) {
    if (p.take("\n")) continue;
    const first = p.here();
    if (p.at("name") && p.at("{", 1)) {
      const n = String(p.take("name")!.v);
      if (blocks.has(n)) bad(first, `${n} already has a block`);
      blocks.add(n);
      block(n);
    } else {
      const chain = [p.any()],
        head = chain[0];
      while (p.take(">>")) chain.push(p.any());
      chain.forEach((e) => jobsIn(e).forEach(job));
      if (
        chain.length === 1 &&
        !p.at("&") &&
        !p.at("=") &&
        (head.op !== "job" || head.fail || head.test)
      )
        bad(
          first,
          head.op === "any"
            ? "This starts nothing. | means or; the arrow is >>"
            : "This starts nothing. Add >> and a job",
        );
      chain.slice(1).forEach((to, k) => {
        if (to.op !== "job" && !to.group) bad(first, "After >>, use {a b} to start both");
        if (to.op !== "job" && to.items.some((x) => x.op !== "job"))
          bad(first, "After >>, a group can only hold jobs");
        if (k === chain.length - 2 && (to.op === "some" || parts(to).some((x) => x.fail || x.test)))
          bad(first, "A condition at the end of a line does nothing. Add >> and a job");
        for (const b of jobsIn(to)) lines.push({ when: chain[k], to: b });
      });
    }
    if (!p.at("\n"))
      bad(
        p.here(),
        p.at("&")
          ? "For all of them, use braces: {a b}"
          : p.at("=")
            ? `Settings go in a block: ${first.v ?? "a"} { tries = 3 }`
            : `Didn't expect ${p.shown(p.here())} here`,
      );
  }
  return wire(jobs, lines);
}

function wire(jobs: Map<string, Job>, lines: Line[]): Graph {
  const tasks = [...jobs.keys()],
    sets = () => new Map(tasks.map((n) => [n, new Set<string>()])),
    next = sets(),
    prev = sets(),
    edges = new Map<string, Edge & { says: Set<string> }>();
  const add = (e: When, to: string, all: string): void => {
    if (e.op !== "job")
      return e.items.forEach((x) =>
        add(
          x,
          to,
          e.op === "some" ? `${e.n} of ${e.items.length}` : all || (e.op === "all" ? "all" : ""),
        ),
      );
    next.get(e.v)!.add(to);
    prev.get(to)!.add(e.v);
    const key = e.v + ">" + to,
      said = [e.fail && e.test?.op !== "code" ? "fail" : "", e.test ? words(e.test) : "", all]
        .filter(Boolean)
        .join(", ");
    if (!edges.has(key)) edges.set(key, { a: e.v, b: to, label: "", says: new Set() });
    edges.get(key)!.says.add(said || "pass");
  };
  lines.forEach((l) => add(l.when, l.to, ""));
  const walk = (n: string) => {
    const seen = new Set<string>(),
      go = [n];
    while (go.length)
      for (const m of next.get(go.pop()!)!)
        if (!seen.has(m)) {
          seen.add(m);
          go.push(m);
        }
    return seen;
  };
  const g: Graph = {
    tasks,
    jobs,
    lines,
    next,
    prev,
    after: new Map(tasks.map((n) => [n, walk(n)])),
    first: [],
    edges: [...edges.values()].map(({ a, b, says }) => ({
      a,
      b,
      label: says.size === 1 && says.has("pass") ? "" : [...says].join(" or "),
    })),
  };
  // Starts by itself: nothing leads in, or it's the first job written in a loop that nothing leads into.
  g.first = tasks.filter((n, i) => {
    const loop = [n, ...tasks.filter((m) => m !== n && together(g, n, m))];
    return loop.every(
      (m) => tasks.indexOf(m) >= i && [...prev.get(m)!].every((q) => loop.includes(q)),
    );
  });
  return g;
}
/** Whether two jobs are in the same loop: each can lead to the other. */
export const together = (g: Graph, a: string, b: string) =>
  g.after.get(a)!.has(b) && g.after.get(b)!.has(a);

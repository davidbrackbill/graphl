import { type Token, bad, lex, parser } from "./parse.ts";
import { cron, time } from "./time.ts";
import type { Edge, Graph, Job, Line, When } from "./types.ts";
import { jobsIn, words } from "./when.ts";

const SETTINGS = ["run", "tries", "backoff", "timeout", "cron", "watch"];
const LENGTH = 'A time is a number and ms, s, m, h or d, such as "30s"';

interface Chain {
  at: Token;
  sides: When[];
  end?: number;
  name: string;
}

/** Reads a program. Throws an error that starts with the line number. */
export function load(src: string): Graph {
  const p = parser(lex(src));
  const jobs = new Map<string, Job>();
  const blocks = new Map<string, { at: Token; set: Partial<Job> }>();
  /** Commands written as a = "command". */
  const runs: typeof blocks = new Map();
  const chains: Chain[] = [];

  while (!p.at("end")) {
    if (p.take("\n")) continue;
    const first = p.here();
    if (p.at("name") && p.at("{", 1)) {
      const n = String(p.take("name")!.v);
      if (blocks.has(n)) bad(first, `${n} already has a block`);
      blocks.set(n, { at: first, set: block(p, n) });
      chains.push({ at: first, sides: [one(n)], name: "" });
    } else {
      const name = p.at("name") && p.at("=", 1) ? String(p.take("name")!.v) : "";
      if (name) p.take("=");
      const run = name && p.take("text");
      if (run) {
        if (runs.has(name)) bad(first, `${name} already has a command`);
        runs.set(name, { at: first, set: { run: String(run.v) } });
        chains.push({ at: first, sides: [one(name)], name: "" });
        if (!p.at("\n")) bad(p.here(), `Didn't expect ${p.shown()} after the command`);
        continue;
      }
      if (name && p.at("number")) bad(first, `Settings go in a block: ${name} { tries = 3 }`);
      if (name && chains.some((c) => c.name === name)) bad(first, `${name} is named twice`);
      chains.push({ at: first, name, ...chain(p, name) });
    }
    if (!p.at("\n"))
      bad(
        p.here(),
        p.at("=") ? "Settings go in a block: a { tries = 3 }" : `Didn't expect ${p.shown()} here`,
      );
  }

  // Which jobs are inside a named chain.
  for (const c of chains) {
    for (const n of [...(c.name ? [c.name] : []), ...c.sides.flatMap(jobsIn)])
      if (n && !jobs.has(n)) jobs.set(n, { tries: 1, scope: "" });
    if (c.name) jobs.get(c.name)!.holds = [...new Set(c.sides.flatMap(jobsIn))];
  }
  for (const c of chains.filter((c) => c.name))
    for (const n of jobs.get(c.name)!.holds!) {
      const j = jobs.get(n)!;
      if (n === c.name) bad(c.at, `${n} can't hold itself`);
      if (j.holds) bad(c.at, `${c.name} can't hold ${n}, which is a named chain too`);
      if (j.scope) bad(c.at, `${n} is already inside ${j.scope}`);
      j.scope = c.name;
    }
  for (const [n, b] of [...runs, ...blocks]) {
    if (b.set.run !== undefined && jobs.get(n)!.run !== undefined)
      bad(b.at, `${n} has two commands`);
    const extra =
      jobs.get(n)!.holds && Object.keys(b.set).find((k) => !["tries", "backoff"].includes(k));
    if (extra)
      bad(
        b.at,
        `${n} is a named chain, so it only takes tries and backoff. Put ${extra} on a job in it`,
      );
    Object.assign(jobs.get(n)!, b.set);
  }

  const lines: Line[] = [];
  const wrote: Token[] = [];
  for (const { at, sides, end, name } of chains) {
    for (const n of sides.flatMap(jobsIn)) {
      const inside = n && jobs.get(n)!.scope;
      if (inside && inside !== name && sides.length + (end === undefined ? 0 : 1) > 1)
        bad(at, `${n} is inside ${inside}, so use ${inside} here`);
    }
    const add = (l: Line) => (lines.push(l), wrote.push(at));
    sides.slice(1).forEach((to, k) => {
      for (const n of jobsIn(to)) add({ when: sides[k], to: n, scope: name });
    });
    if (end !== undefined) add({ when: sides.at(-1)!, end, scope: name });
  }
  return wire(jobs, lines, wrote);
}

const one = (job: string): When => ({
  terms: [{ job, codes: [0], not: false }],
  need: 1,
  group: false,
});
type Parser = ReturnType<typeof parser>;

/** a >> {b c} >> d >> 3 */
function chain(p: Parser, name: string): { sides: When[]; end?: number } {
  const first = p.here();
  const sides = [p.at(">>") ? one("") : p.side()];
  let end: number | undefined;
  while (p.take(">>")) {
    const k = p.take("number");
    if (k) {
      if (+k.v! > 125) bad(k, "A graph can end with 0 to 125. Shells use the rest");
      end = +k.v!;
      break;
    }
    const at = p.here();
    const to = p.side();
    if (to.terms.some((t) => !t.job)) bad(at, "Expected a job's name or a number after >>");
    sides.push(to);
    if (
      !p.at(">>") &&
      (to.terms.some((t) => t.not || t.codes.join() !== "0") || to.need < to.terms.length)
    )
      bad(at, "A condition at the end of a line does nothing. Add >> and a job or a number");
  }
  if (name && sides[0].terms.some((t) => !t.job)) bad(first, `${name} has to start with a job`);
  const plain = sides[0].terms.every((t) => t.job && !t.not && t.codes.join() === "0");
  if (sides.length === 1 && end === undefined) {
    if (!plain || sides[0].need < sides[0].terms.length)
      bad(first, "This starts nothing. Add >> and a job or a number");
    if (!sides[0].group && name)
      bad(first, `${name} needs at least two jobs, as in ${name} = a >> b`);
  }
  return { sides, end };
}

function block(p: Parser, n: string): Partial<Job> {
  const set: Partial<Job> = {};
  const text = (m: string) => {
    const k = p.need("text", m);
    return { v: String(k.v), line: k.line };
  };
  const length = (m: string) => {
    const k = text(m);
    return time(k.v) ? k.v : bad(k, LENGTH);
  };
  p.take("{");
  while (!p.take("}")) {
    const k = p.need("name", "Expected a setting");
    const what = String(k.v) as "run";
    if (!SETTINGS.includes(what))
      bad(
        k,
        `There's no setting called ${what}. A block takes ${SETTINGS.slice(0, -1).join(", ")} and ${SETTINGS.at(-1)}`,
      );
    if (what in set) bad(k, `${n} sets ${what} twice`);
    p.need("=", "Expected =");
    if ((what as string) === "tries") {
      const v = p.need("number", "tries is a whole number, 1 or more");
      if (+v.v! < 1) bad(v, "tries is a whole number, 1 or more");
      set.tries = +v.v!;
    } else if ((what as string) === "backoff") {
      const how = p.take("name");
      if (how && !["exponential", "linear"].includes(String(how.v)))
        bad(how, "backoff can be exponential or linear, or just a time");
      const first = length('Write backoff = "1m", or linear "1m", or exponential "1m"');
      set.backoff = { how: (how?.v ?? "fixed") as "fixed", first };
      if (how && p.at("text")) set.backoff.most = length(LENGTH);
    } else if ((what as string) === "timeout")
      set.timeout = length('timeout needs a time in quotes, such as "10m"');
    else {
      const v = text(`${what} needs text in quotes`);
      if ((what as string) === "cron")
        try {
          cron(v.v);
        } catch (e) {
          bad(v, (e as Error).message);
        }
      set[what] = v.v;
    }
    p.take(",");
  }
  return set;
}

/** Works out what leads to what, and refuses anything that goes backwards. */
function wire(jobs: Map<string, Job>, lines: Line[], wrote: Token[]): Graph {
  const tasks = [...jobs.keys()];
  const sets = () => new Map(tasks.map((n) => [n, new Set<string>()]));
  const [next, prev] = [sets(), sets()];
  const edges = new Map<string, Edge & { says: Set<string> }>();
  const path = (from: string, to: string, seen = new Set<string>()): string[] | null => {
    if (from === to) return [from];
    seen.add(from);
    for (const n of next.get(from)!) {
      const rest = seen.has(n) ? null : path(n, to, seen);
      if (rest) return [from, ...rest];
    }
    return null;
  };
  lines.forEach((l, i) => {
    const { terms, need, group } = l.when;
    for (const t of terms) {
      if (l.to && t.job) {
        const back = path(l.to, t.job);
        if (back?.length === 1)
          bad(wrote[i], `${l.to} can't start itself. To retry it, use ${l.to} { tries = 3 }`);
        if (back)
          bad(
            wrote[i],
            `This goes back: ${[...back, l.to].join(" >> ")}. To retry them, name them: again = ${back.join(" >> ")}, with again { tries = 3 }`,
          );
        next.get(t.job)!.add(l.to);
        prev.get(l.to)!.add(t.job);
      }
      const many =
        !group || terms.length === 1
          ? ""
          : need === terms.length
            ? "all"
            : need > 1
              ? `${need} of ${terms.length}`
              : "";
      const key = `${t.job}>${l.to ?? l.end}`;
      if (!edges.has(key))
        edges.set(key, { a: t.job, b: l.to ?? String(l.end), label: "", says: new Set() });
      edges.get(key)!.says.add([words(t), many].filter(Boolean).join(", ") || "pass");
    }
  });
  const after = new Map(
    tasks.map((n) => {
      const seen = new Set<string>();
      const go = [n];
      while (go.length)
        for (const m of next.get(go.pop()!)!) if (!seen.has(m)) (go.push(m), seen.add(m));
      return [n, seen] as const;
    }),
  );
  const said = (s: Set<string>) => (s.size === 1 && s.has("pass") ? "" : [...s].join(" or "));
  return {
    tasks,
    jobs,
    lines,
    next,
    prev,
    after,
    edges: [...edges.values()].map(({ a, b, says }) => ({ a, b, label: said(says) })),
  };
}

import { type Token, bad, lex, parser } from "./parse.ts";
import { cron, time } from "./time.ts";
import type { Edge, Graph, Job, Line, Settings, When } from "./types.ts";
import { jobsIn, words } from "./when.ts";

const DEFAULTS = ["tries", "retry", "backoff", "timeout"];
const LENGTH = 'A time is a number and ms, s, m, h or d, such as "30s"';

interface Chain {
  at: Token;
  sides: When[];
  end?: number;
  name: string;
}

/** Reads a program. Throws an error that starts with the line number. */
export const load = (src: string) => compile(src, true);
/** The playground supplies its own job implementations. */
export const sketch = (src: string) => compile(src, false);

function compile(src: string, executable: boolean): Graph {
  const p = parser(lex(src));
  const jobs = new Map<string, Job>();
  const blocks = new Map<string, { at: Token; set: Partial<Job> }>();
  /** Commands written as a = "command". */
  const runs: typeof blocks = new Map();
  const chains: Chain[] = [];

  let settings: Settings = {};
  const header = () => p.at("{") && (p.at("}", 1) || p.at("=", 2));
  if (header()) {
    settings = block(p);
    p.need("\n", "Put the first job on a new line");
  }
  while (!p.at("end")) {
    if (p.take("\n")) continue;
    const first = p.here();
    if (header()) bad(first, "Put all graph settings in one opening { } block");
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

  const locations = new Map<string, Token>();
  const history = new Map<string, Token>();
  for (const c of chains) {
    const members = c.sides.flatMap(jobsIn);
    for (const n of [c.name, ...members]) {
      if (!n) continue;
      if (n.includes("@")) {
        history.set(n, c.at);
        continue;
      }
      if (n in Object.prototype) bad(c.at, n + " is a reserved name");
      if (!jobs.has(n)) {
        jobs.set(n, { tries: 1, scope: "" });
        locations.set(n, c.at);
      }
    }
    if (c.name) jobs.get(c.name)!.holds = [...new Set(members)];
  }
  for (const [ref, at] of history) {
    const [n] = ref.split("@");
    if (n && !jobs.has(n)) bad(at, "There's no job called " + n);
    if (!executable) bad(at, "Run history needs the CLI");
  }
  const { cron: _cron, watch: _watch, ...defaults } = settings;
  for (const j of jobs.values()) if (!j.holds) Object.assign(j, defaults);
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
      jobs.get(n)!.holds &&
      Object.keys(b.set).find((k) => !["tries", "backoff", "retry"].includes(k));
    if (extra)
      bad(
        b.at,
        `${n} is a named chain, so it only takes tries, retry and backoff. Put ${extra} on a job in it`,
      );
    Object.assign(jobs.get(n)!, b.set);
  }

  const lines: Line[] = [];
  const wrote: Token[] = [];
  for (const { at, sides, end, name } of chains) {
    for (const n of sides.flatMap(jobsIn)) {
      const inside = n && jobs.get(n)?.scope;
      if (inside && inside !== name && sides.length + (end === undefined ? 0 : 1) > 1)
        bad(at, `${n} is inside ${inside}, so use ${inside} here`);
    }
    const add = (l: Line) => (lines.push(l), wrote.push(at));
    sides.slice(1).forEach((to, k) => {
      for (const n of jobsIn(to)) add({ when: sides[k], to: n, scope: name });
    });
    if (end !== undefined) add({ when: sides.at(-1)!, end, scope: name });
  }
  const g = wire(jobs, lines, wrote, settings, [...history.keys()]);
  if (executable) {
    if (!jobs.size) bad(p.here(), "This graph has no jobs");
    for (const [n, j] of jobs)
      if (!j.holds && !j.run?.trim())
        bad(
          locations.get(n)!,
          n + " has no command. Define " + n + ' = "command" or use "true" for a no-op',
        );
  }
  return g;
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
  const historical = (w: When) => w.terms.some((t) => t.job.includes("@"));
  if (historical(sides[0]) && (name || !p.at(">>")))
    bad(first, "History belongs on the left of a top-level arrow");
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
    if (historical(to)) bad(at, "History cannot be a target");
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

function block(p: Parser, n?: string) {
  const set: Settings & { run?: string } = {};
  const allowed = n ? [...DEFAULTS, "run"] : [...DEFAULTS, "cron", "watch"];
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
    const what = String(k.v);
    if (n && (what === "cron" || what === "watch"))
      bad(k, "Move " + what + " to the opening { } block");
    if (!allowed.includes(what))
      bad(k, "There's no setting called " + what + ". Choose from " + allowed.join(", "));
    if (what in set) bad(k, (n || "The graph") + " sets " + what + " twice");
    p.need("=", "Expected =");
    if (what === "tries") {
      const v = p.need("number", "tries is a whole number, 1 or more");
      if (!Number.isSafeInteger(v.v) || +v.v! < 1) bad(v, "tries is a whole number, 1 or more");
      set.tries = +v.v!;
    } else if (what === "retry") {
      p.need("[", "Use retry = [1 124]");
      const codes: number[] = [];
      while (!p.take("]")) {
        const t = p.need("number", "Expected a retry code or ]");
        const code = Number(t.v);
        if (code < 1 || code > 255) bad(t, "A retry code is 1 to 255");
        if (codes.includes(code)) bad(t, "Duplicate retry code " + code);
        codes.push(code);
      }
      if (!codes.length) bad(k, "List at least one retry code");
      set.retry = codes;
    } else if (what === "backoff") {
      const how = p.take("name");
      if (how && !["exponential", "linear"].includes(String(how.v)))
        bad(how, "backoff can be exponential or linear, or just a time");
      const first = length('Write backoff = "1m", or linear "1m", or exponential "1m"');
      set.backoff = { how: (how?.v ?? "fixed") as "fixed", first };
      if (how && p.at("text")) set.backoff.most = length(LENGTH);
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
      if (what === "watch" || what === "cron") {
        if (set.watch || set.cron) bad(k, "Choose either cron or watch for this graph");
        if (!v.v.trim()) bad(v, "Give watch a file pattern");
        set[what] = v.v;
      } else set.run = v.v;
    }
    p.take(",");
  }
  return set;
}

/** Works out what leads to what, and refuses anything that goes backwards. */
function wire(
  jobs: Map<string, Job>,
  lines: Line[],
  wrote: Token[],
  settings: Settings,
  history: string[],
): Graph {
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
      if (l.to && t.job && !t.job.includes("@")) {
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
    settings,
    history,
    tasks,
    jobs,
    lines,
    next,
    prev,
    after,
    edges: [...edges.values()].map(({ a, b, says }) => ({ a, b, label: said(says) })),
  };
}

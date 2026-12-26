import type { Term, When } from "./types.ts";

export interface Token {
  t: string;
  v?: string | number;
  line: number;
  attached?: boolean;
}
export const bad = (k: { line: number }, m: string): never => {
  throw Error(`Line ${k.line}: ${m}`);
};

/** What to say about symbols that other tools, or older graphs, use. */
const GONE: Record<string, string> = {
  "*": "{a b} already means all of them, so drop the *",
  "|": "Write a line for each instead: a >> c, then b >> c",
  "&": "For all of them, use braces: {a b}",
  "(": "Group jobs with braces: {a b}",
  "<": "[ ] only holds exit codes, such as [3] or [0 3]",
  '"': "This text needs a closing quote",
};

export function lex(src: string): Token[] {
  const re =
    /\/\/[^\n]*|[ \t\r]+|(\n)|("(?:[^"\\\n]|\\.)*")|(\d+(?!\w))|([A-Za-z_]\w*)|(>>|>=|@\w*|[>!{}[\]=.,:])/gy;
  const out: Token[] = [];
  let line = 1;
  let depth = 0;
  while (re.lastIndex < src.length) {
    const c = src[re.lastIndex];
    const m = re.exec(src) || bad({ line }, GONE[c] || `Didn't expect ${c}`);
    const [, newline, text, number, name, op] = m;
    if (newline) {
      if (!depth && out.length && out.at(-1)!.t !== "\n") out.push({ t: "\n", line });
      line++;
    } else if (text) {
      try {
        out.push({ t: "text", v: JSON.parse(text), line });
      } catch {
        bad({ line }, `Can't read ${text}. Write \\\\ for a backslash`);
      }
    } else if (number) out.push({ t: "number", v: +number, line });
    else if (name) out.push({ t: "name", v: name, line });
    else if (op?.startsWith("@")) {
      // In {a@ b}, b is a separate job. In {a @}, @ refers to the whole previous graph.
      const v = op.slice(1) || "last";
      if (v !== "last" && v !== "prev" && !(/^\d+$/.test(v) && Number.isSafeInteger(+v) && +v > 0))
        bad({ line }, "Use @last, @, @prev or a run number such as @3");
      out.push({
        t: "@",
        v: /^\d+$/.test(v) ? +v : v,
        line,
        attached: /[\w\]]/.test(src[m.index - 1] ?? ""),
      });
    } else if (op) {
      if ("{[".includes(op)) depth++;
      if ("}]".includes(op)) depth = Math.max(0, depth - 1);
      out.push({ t: op, line });
    }
  }
  out.push({ t: "\n", line }, { t: "end", line });
  return out;
}

export function parser(toks: Token[]) {
  let i = 0;
  const at = (t: string, k = 0) => toks[i + k]?.t === t;
  const take = (t: string) => (at(t) ? toks[i++] : null);
  const here = () => toks[i];
  const shown = () =>
    at("\n") || at("end") ? "the end of the line" : String(here().v ?? here().t);
  const need = (t: string, m: string): Token => take(t) || bad(here(), `${m}, not ${shown()}`);

  /** a, !a, a[3], a[0 3], a[], or the last few without a name, for the whole graph. */
  function term(): Term {
    const no = !!take("!");
    if (no && at("!")) bad(here(), "One ! is enough");
    if (at("number")) bad(here(), "A number can only end a line, as in a >> 3");
    const name = take("name");
    if (!name && !no && !at("[") && !at("@")) bad(here(), `Expected a job's name, not ${shown()}`);
    let job = String(name?.v ?? "");
    if (at("@") && (!name || here().attached)) job += "@" + take("@")!.v;
    if (!take("[")) return { job, codes: [0], not: no };
    if (no) bad(here(), `Use ! or [ ], not both. !${job} is any code but 0`);
    const codes: number[] = [];
    while (!take("]")) {
      if (at("name")) bad(here(), "[ ] only holds exit codes, such as [3] or [0 3]");
      codes.push(code(need("number", "Expected an exit code or ]")));
    }
    if (!job.includes("@") && at("@") && here().attached) job += "@" + take("@")!.v;
    return { job, codes, not: !codes.length };
  }
  const code = (k: Token) => (+k.v! > 255 ? bad(k, "An exit code is 0 to 255") : +k.v!);

  /** A term, or a group: {a b} for all, !{a b} for one that failed, {a b c} > 1 to count. */
  function side(): When {
    const no = at("!") && at("{", 1);
    if (!no && !at("{")) return { terms: [term()], need: 1, group: false };
    if (no) i++;
    i++;
    const terms: Term[] = [];
    while (!take("}")) {
      if (at("\n") || at("end")) bad(here(), "A { needs a closing }");
      if (at("{")) bad(here(), "A group can't hold another group");
      if (at(",")) bad(here(), "Inside { }, put just a space between jobs");
      const start = here();
      const x = term();
      if (terms.some((t) => t.job === x.job))
        bad(start, x.job + " appears twice in this group. Count each job once");
      if (!x.job) bad(start, "A group needs the names of jobs");
      if (no && (x.not || x.codes.join() !== "0")) bad(start, "Inside !{ }, use plain names");
      terms.push(no ? { ...x, not: true } : x);
    }
    if (!terms.length) bad(here(), "Put jobs inside { }");
    if (at("[")) bad(here(), "Put the [ ] on each job, not on the group");
    if (!at(">") && !at(">=")) return { terms, need: no ? 1 : terms.length, group: true };
    const more = toks[i++].t === ">" ? 1 : 0;
    const v = need("number", "Expected how many");
    const n = +v.v! + more;
    if (n < 1) bad(v, "Count at least one job");
    if (n > terms.length) bad(v, `There are only ${terms.length} here, so this could never hold`);
    return { terms, need: n, group: true };
  }
  return { at, take, here, shown, need, side };
}

import type { Test, When } from "./types.ts";

export interface Token {
  t: string;
  v?: string | number;
  line: number;
}
export const bad = (k: { line: number }, m: string): never => {
  throw Error(`Line ${k.line}: ${m}`);
};

export function lex(src: string): Token[] {
  const out: Token[] = [],
    re =
      /\/\/[^\n]*|[ \t\r]+|(\n)|("(?:[^"\\\n]|\\.)*")|(-?\d+(?:\.\d+)?(?!\w))|([A-Za-z_]\w*)|(>>|==|!=|<=|>=|[<>|&!{}()[\]=.,:])/gy;
  let line = 1,
    depth = 0;
  while (re.lastIndex < src.length) {
    const from = re.lastIndex,
      m = re.exec(src);
    if (!m)
      bad(
        { line },
        src[from] === "*"
          ? "{a b} already means all of them, so drop the *"
          : src[from] === '"'
            ? "This text needs a closing quote"
            : `Didn't expect ${src[from]}`,
      );
    const [, nl, str, num, name, op] = m!;
    if (nl) {
      if (!depth && out.length && !["\n", ">>", "|"].includes(out.at(-1)!.t))
        out.push({ t: "\n", line });
      line++;
      continue;
    }
    if (str) {
      let v = "";
      try {
        v = JSON.parse(str);
      } catch {
        bad({ line }, `Can't read ${str}. Write \\\\ for a backslash`);
      }
      out.push({ t: "text", v, line });
    } else if (num) out.push({ t: "number", v: +num, line });
    else if (name) out.push({ t: "name", v: name, line });
    else if (op) {
      if ("{[(".includes(op)) depth++;
      if ("}])".includes(op)) depth = Math.max(0, depth - 1);
      if ([">>", "|"].includes(op) && out.at(-1)?.t === "\n") out.pop(); // a line may go on below
      out.push({ t: op, line });
    }
  }
  out.push({ t: "\n", line }, { t: "end", line });
  return out;
}

export function parser(toks: Token[]) {
  let i = 0;
  const at = (t: string, k = 0) => toks[i + k]?.t === t,
    take = (t: string) => (at(t) ? toks[i++] : null),
    here = () => toks[i];
  const shown = (k: Token) =>
    k.t === "\n" || k.t === "end" ? "the end of the line" : String(k.v ?? k.t);
  const need = (t: string, m: string): Token =>
    take(t) || bad(here(), `${m}, not ${shown(here())}`);
  const list = <T>(one: () => T, sep: string): T[] => {
    const xs = [one()];
    while (take(sep)) xs.push(one());
    return xs;
  };

  const any = (): When => {
    const xs = list(unit, "|");
    return xs.length > 1 ? { op: "any", items: xs } : xs[0];
  };
  function unit(): When {
    const no = !!take("!");
    if (no && at("!")) bad(here(), "One ! is enough");
    if (at("(")) bad(here(), "Group jobs with braces: {a b}");
    if (take("{")) {
      const items: When[] = [];
      while (!at("}")) {
        if (at("\n") || at("end")) bad(here(), "A { needs a closing }");
        if (at(",") || at("&")) bad(here(), "Inside { }, put just a space between jobs");
        items.push(any());
      }
      i++;
      if (!items.length) bad(here(), "Put jobs inside { }");
      if (at("[")) bad(here(), "Put the [ ] on each job, not on the group");
      if (items.length > 1 && (at(">") || at(">="))) {
        const more = toks[i++].t === ">",
          v = need("number", "Expected how many"),
          n = +v.v! + (more ? 1 : 0);
        if (!Number.isInteger(n) || n < 1)
          bad(v, "Count with a whole number, and at least one job");
        if (n > items.length)
          bad(v, `There are only ${items.length} here, so this could never hold`);
        return { op: "some", items: no ? items.map(flip) : items, n, group: true }; // !{a b c} > 1 counts the ones that failed
      }
      const e: When = items.length > 1 ? { op: "all", items, group: true } : items[0];
      return no ? flip(e) : e;
    }
    const n = need("name", "Expected a job's name"),
      e: When = { op: "job", v: String(n.v), fail: no, line: n.line };
    if (take("[")) {
      if (at("name") && at("]", 1) && ["pass", "fail"].includes(String(here().v)))
        bad(
          here(),
          here().v === "pass"
            ? `Write just ${n.v}. It already means ${n.v} passed`
            : `Write !${n.v} for when ${n.v} fails`,
        );
      if (at("number")) {
        const c = toks[i++],
          v = +c.v!;
        if (!Number.isInteger(v) || v < 0 || v > 255)
          bad(c, "An exit code is a whole number from 0 to 255");
        e.test = { op: "code", v };
      } else e.test = or();
      need("]", "Expected ]");
      if (at("=")) bad(here(), `Settings go in a block: ${n.v} { tries = 3 }`);
    }
    return e;
  }
  // Not all passed = one failed. Not any passed = all failed. Not 2 of 3 passed = 2 of 3 failed.
  const flip = (e: When): When =>
    e.op === "job"
      ? { ...e, fail: !e.fail }
      : e.op === "some"
        ? { op: "some", items: e.items.map(flip), n: e.items.length - e.n + 1 }
        : { op: e.op === "all" ? "any" : "all", items: e.items.map(flip) };

  const or = (): Test => {
    const xs = list(and, "|");
    return xs.length > 1 ? { op: "any", items: xs } : xs[0];
  };
  const and = (): Test => {
    const xs = list(test, "&");
    return xs.length > 1 ? { op: "all", items: xs } : xs[0];
  };
  function test(): Test {
    if (take("!")) return { op: "not", a: test() };
    if (at("(")) bad(here(), "There are no ( ) here. & goes before |, and ! goes on one field");
    const path = [String(need("name", "Expected a field of the job's JSON").v)];
    while (take(".")) path.push(String(need("name", "Expected a field").v));
    const c = ["==", "!=", "<=", ">=", "<", ">"].find((o) => at(o));
    if (!c) {
      if (at("=")) bad(here(), "Compare with ==");
      return { op: "has", path };
    }
    i++;
    const v =
      take("number") ||
      take("text") ||
      take("name") ||
      bad(here(), "Expected a value to compare with");
    if (!["==", "!="].includes(c) && v.t !== "number") bad(v, `${c} needs a number`);
    return { op: "is", path, c, v: v.v! };
  }
  return { at, take, need, here, any, shown };
}

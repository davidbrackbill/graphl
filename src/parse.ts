import type { Guard, Term } from "./types.ts";

export const bad = (line: number, message: string): never => {
  throw Error(`Line ${line}: ${message}`);
};

interface Token {
  text: string;
  line: number;
}
function lex(source: string) {
  const tokens: Token[] = [];
  let line = 1,
    depth = 0;
  for (const [text] of source.matchAll(/\/\/[^\n]*|[ \t\r]+|\n|>>|>=|[a-zA-Z_]\w*|\d+|./g)) {
    if (text === "\n") {
      if (!depth) tokens.push({ text, line });
      line++;
    } else if (text.trim() && !text.startsWith("//")) {
      if (text === "[")
        bad(line, "Use a for true or !a for false. Write both lines for either outcome");
      if (text === "@" || text === '"')
        bad(line, "Models contain nodes and arrows. Remove history, commands and settings");
      if (text === "{") depth++;
      if (text === "}") depth--;
      tokens.push({ text, line });
    }
  }
  tokens.push({ text: "\n", line }, { text: "", line });
  return tokens;
}

export function parser(source: string) {
  const tokens = lex(source);
  let i = 0;
  const here = () => tokens[i];
  const take = (text: string) => here().text === text && !!tokens[i++];
  const error = (message: string) => bad(here().line, message);
  const name = () => {
    const s = here().text;
    if (!/^[A-Za-z_]\w*$/.test(s)) error("Expected a node name");
    if (s in Object.prototype) error(s + " is a reserved name");
    i++;
    return s;
  };
  function term(): Term {
    const value = !take("!");
    return { name: name(), value };
  }
  function guard(): Guard {
    const negative = here().text === "!" && tokens[i + 1]?.text === "{";
    if (negative) i++;
    if (!take("{")) return { terms: [term()], need: 1 };
    const terms: Term[] = [];
    const seen = new Set<string>();
    while (!take("}")) {
      if (here().text === "\n") error("Missing closing }");
      const at = here().line;
      const t = term();
      if (seen.has(t.name)) bad(at, t.name + " appears twice in this group");
      seen.add(t.name);
      if (negative && !t.value) bad(at, "Use plain names inside !{ }");
      terms.push(negative ? { ...t, value: false } : t);
    }
    if (!terms.length) error("An empty group has no nodes");
    let need = negative ? 1 : terms.length;
    if (here().text === ">" || here().text === ">=") {
      const extra = tokens[i++].text === ">" ? 1 : 0;
      if (!/^\d+$/.test(here().text)) error("Expected a count");
      need = Number(here().text) + extra;
      if (need < 1 || need > terms.length)
        error("The threshold must match between 1 and " + terms.length + " nodes");
      i++;
    }
    return { terms, need };
  }
  const done = () => {
    while (take("\n")) {}
    return here().text === "";
  };
  function chain() {
    const line = here().line;
    const label = tokens[i + 1]?.text === "=" ? name() : undefined;
    if (label) take("=");
    const stages = [guard()];
    while (take(">>")) stages.push(guard());
    if (!take("\n")) error("Expected >> or the end of the line");
    const last = stages.at(-1)!;
    if (last.terms.some((t) => !t.value) || last.need !== last.terms.length)
      bad(line, "A condition needs a following arrow");
    if (label && stages.length === 1 && last.terms.length === 1)
      bad(line, "A named chain needs at least two nodes");
    return { line, label, stages };
  }
  return { chain, guard, done };
}

#!/usr/bin/env bun
import { load, query, possible, condition, mermaid, alloy } from "./index.ts";

const usage = `grpl check FILE
grpl chart FILE [QUERY]
grpl ask FILE TRAVERSAL
grpl possible FILE CONDITION
grpl alloy FILE [CONDITION]`;
const [command, file, question, ...rest] = process.argv.slice(2);
try {
  if (!command || command === "--help") console.log(usage);
  else {
    if (!file || rest.length) throw Error(usage);
    const g = load(await Bun.file(file).text());
    switch (command) {
      case "check":
        if (question !== undefined) throw Error(usage);
        console.log(`Valid model with ${g.names.length} nodes`);
        break;
      case "chart":
        console.log(mermaid(g, undefined, question ? query(g, question).nodes : []));
        break;
      case "ask": {
        if (!question) throw Error(usage);
        const result = query(g, question);
        if (!result.origin) throw Error("Use possible for Boolean conditions");
        console.log(result.nodes.join(" "));
        break;
      }
      case "possible": {
        if (!question) throw Error(usage);
        const result = possible(g, condition(g, question));
        console.log(result.status);
        if (result.status === "possible")
          for (const [n, v] of Object.entries(result.choices)) console.log(n, v);
        if (result.status === "limit") process.exitCode = 2;
        break;
      }
      case "alloy":
        console.log(alloy(g, question ? condition(g, question) : undefined));
        break;
      default:
        throw Error(usage);
    }
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 2;
}

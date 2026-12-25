// Draws a run with Mermaid 13. With its log, the picture plays the run back.
import mermaid from "mermaid";
// @ts-ignore: a plain script, shared with the playground
import play from "./mermaid-run.js";
import { mermaid as chart } from "./mermaid.ts";
import type { Graph } from "./types.ts";
import type { Run } from "./history.ts";

let ready: Promise<void> | undefined;
export const text = (g: Graph, r: Run, replay: boolean) => chart(g, { state: r.state, value: r.value, rounds: r.rounds, ...(replay ? { log: r.log } : {}) });
export async function picture(g: Graph, r: Run, replay: boolean): Promise<string> {
  await (ready ||= mermaid.registerPlugins([play]));
  return (await mermaid.render("run", text(g, r, replay))).svg;
}

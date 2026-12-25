// Draws a run with Mermaid 13: either what happened in each job, or the run played back.
import mermaid from "mermaid";
// @ts-ignore: a plain script, shared with the playground
import play from "./mermaid-run.js";
import { mermaid as chart } from "./mermaid.ts";
import type { Graph } from "./types.ts";
import type { Run } from "./history.ts";

let ready: Promise<void> | undefined;
export const text = (g: Graph, r: Run, replay: boolean) =>
  chart(g, r.progress, { detail: !replay, replay });
export async function picture(g: Graph, r: Run, replay: boolean): Promise<string> {
  await (ready ||= mermaid.registerPlugins([play]));
  return (await mermaid.render("run", text(g, r, replay))).svg;
}

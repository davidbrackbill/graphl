import {
  load,
  mermaid,
  alloy,
  evaluate,
  query,
  possible,
  type Graph,
  type Values,
  type Guard,
} from "./index.ts";
import ci from "../ci.graph" with { type: "text" };
import vote from "../check.graph" with { type: "text" };
import release from "../release.graph" with { type: "text" };

const renderer = (window as unknown as { mermaid: typeof import("mermaid").default }).mermaid;
renderer.initialize({
  startOnLoad: false,
  securityLevel: "strict",
  theme: "base",
  themeVariables: {
    fontFamily: "system-ui, sans-serif",
    fontSize: "15px",
    lineColor: "#525862",
    primaryColor: "#f7f8fa",
    primaryTextColor: "#202429",
    primaryBorderColor: "#68707c",
    edgeLabelBackground: "#ffffff",
  },
  flowchart: { curve: "basis", nodeSpacing: 36, rankSpacing: 40, padding: 13 },
});

const examples: Record<string, string> = {
  "Build checks": ci,
  "Weekend plans": "is_weekend >> relax\n!is_weekend >> work",
  "Majority vote": vote,
  "Named chain": release,
  "Either check": "build >> {lint test}\nlint >> deploy\ntest >> deploy",
};
const el = (id: string) => document.getElementById(id)!;
const source = el("source") as HTMLTextAreaElement;
const ask = el("ask") as HTMLInputElement;
const select = el("example") as HTMLSelectElement;
const canvas = el("canvas");
const modal = el("modal") as HTMLDialogElement;
const disable = (id: string, value: boolean) => ((el(id) as HTMLButtonElement).disabled = value);
const message = (e: unknown) => (e as Error).message;
function button(text: string, action: () => void, kind = "") {
  const b = document.createElement("button");
  b.textContent = text;
  b.onclick = action;
  b.className = kind;
  return b;
}

let graph: Graph | undefined,
  choices: Values = {},
  highlight: string[] = [],
  search: Guard | undefined;
let revision = 0,
  diagram = "",
  exporting = "";
function scenario() {
  const g = graph!;
  const state = evaluate(g, choices);
  const steps = Object.entries(choices);
  const rewind = (i: number) => {
    choices = Object.fromEntries(steps.slice(0, i));
    update();
  };
  el("undo").onclick = () => rewind(-1);
  el("reset").onclick = () => rewind(0);
  disable("undo", !steps.length);
  disable("reset", !steps.length);
  el("trail").replaceChildren(
    ...steps.map(([n, v], i) => {
      const b = button(n + " = " + v, () => rewind(i));
      b.title = "Undo from " + n;
      return b;
    }),
  );
  el("hint").textContent = state.ready.length
    ? "Choose an answer for any ready node."
    : "No further choices in this scenario.";
  el("choices").replaceChildren(
    ...state.ready.map((n) => {
      const row = document.createElement("div");
      row.className = "choice";
      const name = document.createElement("strong");
      name.textContent = n;
      const actions = document.createElement("div");
      actions.className = "actions";
      for (const v of [true, false]) {
        const b = button(
          String(v),
          () => {
            choices[n] = v;
            update();
          },
          v ? "yes" : "no",
        );
        b.setAttribute("aria-label", n + " " + v);
        actions.append(b);
      }
      row.append(name, actions);
      return row;
    }),
  );
  return state;
}

async function draw(code: string, g: Graph) {
  const token = ++revision;
  disable("svg", true);
  try {
    const result = await renderer.render("model" + token, code);
    if (token !== revision) return;
    canvas.innerHTML = result.svg;
    const svg = canvas.querySelector("svg")!;
    svg.setAttribute("width", String(svg.viewBox.baseVal.width));
    svg.setAttribute("height", String(svg.viewBox.baseVal.height));
    for (const node of canvas.querySelectorAll<SVGGElement>("g.node")) {
      const id = /^n(\d+)$/.exec(node.dataset.id ?? "");
      if (!id) continue;
      const name = g.names[Number(id[1])];
      node.setAttribute("role", "button");
      node.setAttribute("tabindex", "0");
      node.setAttribute("aria-label", "Ancestors of " + name);
      node.onclick = () => inspect(":" + name);
      node.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          inspect(":" + name);
        }
      };
    }
    disable("svg", false);
  } catch (e) {
    if (token === revision) canvas.textContent = message(e);
  }
}

const narrow = matchMedia("(max-width:650px)");
narrow.onchange = () => update();
function inspect(text: string) {
  ask.value = text;
  update();
}
function update() {
  if (!graph) return;
  const g = graph;
  const state = scenario();
  highlight = [];
  search = undefined;
  const answer = el("answer");
  answer.textContent = "";
  answer.className = "";
  disable("possible", true);
  if (ask.value.trim())
    try {
      const q = query(g, ask.value, state.values);
      highlight = q.nodes;
      search = q.guard;
      disable("possible", !search);
      answer.textContent = q.guard
        ? q.yes
          ? "Matches this scenario."
          : "No match in this scenario."
        : q.nodes.join(" · ") || "No matching nodes.";
    } catch (e) {
      answer.textContent = message(e);
      answer.className = "error";
    }
  const code = mermaid(g, state, highlight, narrow.matches ? "TB" : "LR");
  if (code !== diagram) {
    diagram = code;
    void draw(code, g);
  }
}

function compile() {
  revision++;
  choices = {};
  diagram = "";
  graph = undefined;
  el("err").textContent = "";
  for (const id of ["export", "undo", "reset", "inspect", "possible", "svg"]) disable(id, true);
  for (const id of ["status", "answer", "chips", "choices", "trail", "hint", "canvas"])
    el(id).replaceChildren();
  try {
    graph = load(source.value);
  } catch (e) {
    el("err").textContent = message(e);
    return;
  }
  disable("inspect", false);
  disable("export", false);
  el("status").textContent = graph.names.length === 1 ? "1 node" : graph.names.length + " nodes";
  const first = graph.order[0],
    last = graph.names.find((n) => !graph!.next.get(n)!.size)!;
  const parents = [...graph.prev.get(last)!];
  const samples = [first + ".", first + ":", "." + last, ":" + last, "!" + first];
  if (parents.length > 1) samples.push("{" + parents.join(" ") + "}");
  if (graph.names.includes("deploy") && graph.names.includes("test"))
    samples.push("{deploy !test}");
  el("chips").replaceChildren(...samples.map((s) => button(s, () => inspect(s))));
  update();
}
el("possible").onclick = () => {
  if (!graph || !search) return;
  const result = possible(graph, search);
  const answer = el("answer");
  answer.textContent =
    result.status === "limit"
      ? "Search limit reached. Export to Alloy to check further."
      : result.status === "impossible"
        ? "Impossible. No scenario satisfies this condition."
        : "Possible in the model.";
  if (result.status === "possible")
    answer.append(
      button("Show scenario", () => {
        choices = result.choices;
        update();
      }),
    );
};
el("form").onsubmit = (e) => {
  e.preventDefault();
  update();
};
ask.oninput = () => update();
source.oninput = () => {
  select.value = "";
  compile();
};
for (const title of Object.keys(examples)) select.add(new Option(title, title));
select.add(new Option("Custom model", ""));
select.options[select.options.length - 1].disabled = true;
select.onchange = () => {
  source.value = examples[select.value];
  ask.value = "";
  compile();
};
function download(text: string, name: string, type: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
function show(format: "als" | "mmd") {
  exporting = format;
  const isAlloy = format === "als";
  el("code").textContent = isAlloy ? alloy(graph!, search) : diagram;
  el("about").textContent = isAlloy
    ? search
      ? "Open in Alloy 6 and run possible to check the current condition across all scenarios."
      : "Open in Alloy 6 and run a reach command to check whether that node can ever be reached."
    : "The current diagram includes your choices and query highlights.";
  el("als").className = isAlloy ? "primary" : "";
  el("mmd").className = isAlloy ? "" : "primary";
}
el("export").onclick = () => {
  show("mmd");
  modal.showModal();
};
el("mmd").onclick = () => show("mmd");
el("als").onclick = () => show("als");
el("close").onclick = () => modal.close();
el("save").onclick = () => download(el("code").textContent!, "model." + exporting, "text/plain");
el("svg").onclick = () =>
  download(
    new XMLSerializer().serializeToString(canvas.querySelector("svg")!),
    "model.svg",
    "image/svg+xml",
  );
async function copy(id: string, text: string) {
  const b = el(id),
    label = b.textContent;
  try {
    await navigator.clipboard.writeText(text);
    b.textContent = "Copied";
    setTimeout(() => (b.textContent = label), 1400);
  } catch {
    window.prompt("Copy this text", text);
  }
}
el("copy").onclick = () => copy("copy", el("code").textContent!);
el("share").onclick = () => {
  const url = new URL(location.href);
  url.hash = new URLSearchParams({
    model: source.value,
    query: ask.value,
    choices: JSON.stringify(choices),
  }).toString();
  void copy("share", url.href);
};
el("zoom").onclick = () => {
  el("zoom").textContent = canvas.classList.toggle("large") ? "Fit" : "Actual size";
};
el("expand").hidden = !document.fullscreenEnabled;
el("expand").onclick = () =>
  document.fullscreenElement ? document.exitFullscreen() : el("diagram").requestFullscreen();
document.onfullscreenchange = () =>
  (el("expand").textContent = document.fullscreenElement ? "Collapse" : "Expand");

const params = new URLSearchParams(location.hash.slice(1));
source.value = params.get("model") ?? examples[select.value];
if (params.has("model")) select.value = "";
ask.value = params.get("query") ?? "";
compile();
if (graph && params.has("choices")) {
  try {
    const shared = JSON.parse(params.get("choices")!);
    if (!shared || typeof shared !== "object" || Array.isArray(shared)) throw Error();
    evaluate(graph, shared);
    choices = shared;
    update();
  } catch {
    el("err").textContent = "This link has invalid choices. Showing the original model.";
  }
}

/* Mermaid 13 extension: plays the `run` block that Graph.mermaid(g, progress) writes.
     await mermaid.registerPlugins([MermaidRun])       // a <script> tag, or require("./mermaid-run.js") in Node
   Tasks change colour and text as the run goes, in time with the dots Mermaid already draws.
   The final state stays up for `hold` steps, then it loops. Without the extension the chart
   still renders: finished colours, moving dots. */
const MermaidRun = (() => {
  const LOOK = {
    // fill, stroke, text, dashed
    waiting: ["#ffffff", "#999999", "#777777", true],
    running: ["#ffe600", "#000000", "#000000"],
    pass: ["#000000", "#000000", "#ffffff"],
    fail: ["#c9200f", "#c9200f", "#ffffff"],
    backoff: ["#ffffff", "#000000", "#000000", true],
  };
  const HOLD = 2,
    num = (x) => +x.toFixed(6);

  return {
    kind: "extension",
    id: "run",
    config: { id: "run", keys: { run: "open", runEdges: "open" } },
    postRender(tree, ctx) {
      const plan = ctx.config.run;
      if (ctx.diagram !== "flowchart" || !plan || typeof plan !== "object") return;
      const rows = Object.entries(plan)
        .filter(([, v]) => typeof v === "string")
        .map(([n, v]) => [
          n,
          v
            .split(",")
            .map((x) => {
              const [, at, look, more] = /^\s*(\d+) (\w+)(?: (.*?))?\s*$/.exec(x) || [];
              return {
                at: +at,
                look,
                text: look === "backoff" ? `wait ${more}` : more ? `${look}, ${more}` : look,
              };
            })
            .filter((x) => LOOK[x.look]),
        ]);
      const last = Math.max(1, ...rows.flatMap((r) => r[1].map((x) => x.at))),
        hold = Math.max(1, Math.min(60, Math.round(+plan.hold) || HOLD));
      const second = +ctx.config.flowchart?.stepDuration || 1,
        dur = num((last - 1 + hold) * second),
        frac = (s) => num(((s - 1) * second) / dur);

      // 1. Put Mermaid's own dots on this loop's clock, and play each one every time its edge fires, not just the first.
      const edges = ctx.config.runEdges || {},
        edgeOf = (n) => {
          for (; n !== undefined; n = tree.parent(n))
            if (tree.tag(n) === "g" && tree.getAttr(n, "data-id"))
              return tree.getAttr(n, "data-id");
        };
      for (const a of tree.find(
        (n, t) =>
          ["animate", "animateMotion"].includes(t.tag(n)) && t.getAttr(t.parent(n), "data-step"),
      )) {
        const said = String(edges[edgeOf(a)] ?? tree.getAttr(tree.parent(a), "data-step"))
          .split(",")
          .map(Number)
          .filter((s) => s >= 1 && s <= last);
        const move = tree.tag(a) === "animateMotion",
          v = [],
          t = [],
          add = (x, at) => {
            v.push(x);
            t.push(num(Math.min(1, at)));
          };
        if (said[0] !== 1) add(0, 0);
        for (const s of said) {
          if (move) {
            add(0, frac(s));
            add(1, frac(s + 1));
          } else {
            if (t.at(-1) === frac(s)) (v.pop(), t.pop());
            add(1, frac(s));
            add(0, frac(s + 1));
          }
        }
        if (move && t.at(-1) < 1) add(1, 1);
        tree.setAttr(a, "dur", dur);
        tree.setAttr(a, move ? "keyPoints" : "values", v.join(";"));
        tree.setAttr(a, "keyTimes", t.join(";"));
      }
      // 2. Cover each task with one layer per earlier state, visible only while it lasts.
      for (const [name, past] of rows) {
        const node = tree.find({ class: "node", "data-id": name })[0];
        const box = node && tree.children(node).find((n) => tree.tag(n) === "rect");
        const words = node && tree.children(node).find((n) => tree.tag(n) === "text");
        if (!box || !words || !past.length) continue;
        const lines = tree.children(words).filter((n) => tree.tag(n) === "tspan"),
          title = lines.length ? tree.textOf(tree.children(lines[0])[0]) : name;
        const y = lines.length > 1 ? lines.map((n) => +tree.getAttr(n, "y")) : [-3.4, 12.7];
        const all = past[0].at > 1 ? [{ at: 1, look: "waiting", text: "waiting" }, ...past] : past;
        all.slice(0, -1).forEach((x, i) => {
          const from = frac(x.at),
            to = frac(all[i + 1].at),
            [fill, stroke, color, dashed] = LOOK[x.look];
          const layer = tree.append(node, "g", { opacity: 0 });
          tree.append(layer, "animate", {
            attributeName: "opacity",
            values: from ? "0;1;0" : "1;0",
            keyTimes: from ? `0;${from};${to}` : `0;${to}`,
            calcMode: "discrete",
            dur,
            repeatCount: "indefinite",
          });
          const size = Object.fromEntries(
            ["x", "y", "width", "height"].map((k) => [k, +tree.getAttr(box, k)]),
          );
          if (dashed)
            tree.append(layer, "rect", { ...size, fill, stroke: fill, "stroke-width": 4 }); // hide the border below
          tree.append(layer, "rect", {
            ...size,
            fill,
            stroke,
            "stroke-width": 2,
            ...(dashed ? { "stroke-dasharray": "4 4" } : {}),
          });
          const text = tree.append(layer, "text", { "text-anchor": "middle", fill: color });
          [title, x.text].forEach((t, k) =>
            tree.appendText(tree.append(text, "tspan", { x: 0, y: y[k] }), t),
          );
        });
      }
    },
  };
})();
if (typeof module !== "undefined") module.exports = MermaidRun;

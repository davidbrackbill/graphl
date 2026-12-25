/* Plays a graph forward in turns, with pretend exit codes instead of real commands. Each turn, everything
   running ends, then Graph.advance says what starts. A backoff takes one turn, standing in for the real wait.
   codes = {job: [first run, second run, ...]}; the last one repeats. A job without any passes.
   Returns every turn as a frame, and the run itself for Graph.mermaid. */
const Play = (() => {
  const list = (xs) =>
    xs.length < 4 ? xs.join(", ") : xs.slice(0, 3).join(", ") + ` and ${xs.length - 3} more`;
  function sim(g, codes = {}) {
    const run = Graph.fresh();
    const frames = [];
    Graph.advance(g, run);
    for (let turn = 0; turn < 500; turn++) {
      const going = Graph.active(g, run);
      const running = going.filter((a) => a.state === "running");
      const rested = going.filter((a) => a.state === "backoff");
      const f = {
        log: [...run.frames.at(-1).log],
        state: Graph.states(g, run),
        codes: Graph.codes(g, run),
        wait: Object.fromEntries(rested.map((a) => [a.job, a.wait])),
      };
      frames.push(f);
      if (Graph.finished(g, run)) {
        const v = Graph.verdict(g, run);
        f.bad = v.code !== 0;
        f.note = Graph.summary(v);
        f.log.push(`graph ended with ${v.code}`);
        break;
      }
      const name = (a) => {
        const { scope } = g.jobs.get(a.job);
        const chain = scope ? Graph.current(run, scope).try : 1;
        return (
          a.job +
          (a.try > 1 ? ` (try ${a.try})` : "") +
          (chain > 1 ? ` (${scope}, try ${chain})` : "")
        );
      };
      f.note = [
        running.length && `running ${list(running.map(name))}`,
        rested.length && `waiting ${list(rested.map((a) => `${a.wait} to retry ${a.job}`))}`,
      ]
        .filter(Boolean)
        .join(", ");
      f.note = f.note[0].toUpperCase() + f.note.slice(1);
      for (const a of running) {
        const mine = codes[a.job] || [0];
        a.code = mine[Math.min(a.n, mine.length) - 1];
        a.state = a.code ? "fail" : "pass";
      }
      Graph.advance(g, run, running, rested);
    }
    return { frames, run };
  }
  return { sim };
})();
if (typeof module !== "undefined") module.exports = Play;

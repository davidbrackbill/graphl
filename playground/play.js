/* Plays a graph forward in turns, with pretend endings instead of real commands. Each turn, everything
   running ends, then Graph.advance says what starts. A backoff takes one turn, standing in for the real wait.
   endings = {job: [first try, second try, ...]}; the last one repeats. A job without any just passes.
   Returns every turn as a frame, and the run itself for Graph.mermaid. */
const Play = (() => {
  const list = (xs) =>
    xs.length < 4 ? xs.join(", ") : xs.slice(0, 3).join(", ") + ` and ${xs.length - 3} more`;
  function sim(g, endings = {}) {
    const run = Graph.fresh(),
      frames = [];
    Graph.start(g, run);
    for (let turn = 0; turn < 500; turn++) {
      const { log, fired } = run.frames.at(-1),
        going = Graph.active(g, run),
        state = Graph.states(g, run);
      const ends = JSON.parse(JSON.stringify(Graph.ends(g, run))),
        wait = Object.fromEntries(going.filter((a) => a.wait).map((a) => [a.job, a.wait]));
      const f = { log: [...log], fired, state, ends, wait };
      frames.push(f);
      if (!going.length) {
        const v = Graph.verdict(g, run);
        f.bad = v.done === "fail";
        f.note = Graph.summary(v);
        f.log.push(f.bad ? "run failed" : "run passed");
        break;
      }
      const running = going.filter((a) => a.state === "running"),
        rested = going.filter((a) => a.state === "backoff");
      f.note = [
        running.length &&
          `running ${list(running.map((a) => (a.try > 1 ? `${a.job} (try ${a.try})` : a.job)))}`,
        rested.length && `waiting ${list(rested.map((a) => `${a.wait} to retry ${a.job}`))}`,
      ]
        .filter(Boolean)
        .join(", ");
      f.note = f.note[0].toUpperCase() + f.note.slice(1);
      for (const a of running) {
        const mine = endings[a.job];
        Object.assign(
          a,
          mine ? mine[Math.min(a.try, mine.length) - 1] : { state: "pass", code: 0 },
        );
      }
      Graph.advance(g, run, running, rested);
    }
    return { frames, run };
  }
  return { sim };
})();
if (typeof module !== "undefined") module.exports = Play;

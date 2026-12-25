/* Plays a graph forward in turns, with pretend answers instead of real commands. Each turn, whatever is
   running ends, then Graph.step says what starts next. Returns every turn as a frame.
   answers = {task: [first round, second round, ...]}; the last one repeats. A task without any uses
   the answer the graph gives it, or just passes. */
const Play = (() => {
  const G = typeof Graph !== "undefined" ? Graph : require("./graph.js");
  // "fail, approve, {"score": 9}" -> ["fail", "approve", {score: 9}]
  function read(text) {
    let depth = 0, quoted = false; const out = [""];
    for (const c of text) {
      if (c === '"') quoted = !quoted;
      if (!quoted && "[{".includes(c)) depth++; if (!quoted && "]}".includes(c)) depth--;
      if (c === "," && !depth && !quoted) out.push(""); else out[out.length - 1] += c;
    }
    return out.map(s => { s = s.trim(); try { return JSON.parse(s); } catch { if (/^[[{]/.test(s)) throw Error("That JSON isn't complete"); return s; } });
  }
  function sim(g, answers = {}) {
    const state = Object.fromEntries(g.tasks.map(n => [n, "waiting"])), value = {}, rounds = {}, tries = {}, frames = [], live = { state, value, rounds };
    const list = xs => xs.length < 4 ? xs.join(", ") : xs.slice(0, 3).join(", ") + ` and ${xs.length - 3} more`;
    const say = v => v === undefined ? "" : ": " + (typeof v === "string" ? v : JSON.stringify(v));
    for (let turn = 0; turn < 300; turn++) {
      const log = [], loop = []; let next, endless;
      for (const n of g.tasks) if (state[n] === "running") {
        const mine = answers[n], end = G.outcome(g, n, mine ? mine[Math.min(tries[n], mine.length) - 1] : g.does.get(n)?.is);
        state[n] = end.state; if (end.value === undefined) delete value[n]; else value[n] = end.value;
        log.push(`${n} ${end.state}${end.why ? ": " + end.why : say(end.value)}`);
      }
      for (;;) {
        next = G.step(g, live);
        for (const s of ["skipped", "blocked"]) for (const n of next[s]) { state[n] = s; log.push(`${n} ${s}`); }
        if (next.skipped.length || next.blocked.length) continue;
        const go = next.again.find(a => { if ((rounds[a.to] || 1) < 10 || g.tables.get("rounds").has(a.to)) return true; endless = a.to; });
        if (!go) break;
        rounds[go.to] = (rounds[go.to] || 1) + 1; loop.push(go.to);
        for (const n of go.tasks) if (state[n] !== "waiting") { state[n] = "waiting"; delete value[n]; log.push(`${n} waiting: going again`); }
      }
      if (!endless) for (const n of next.start) { state[n] = "running"; tries[n] = (tries[n] || 0) + 1; log.push(`${n} running`); }
      const f = { state: { ...state }, value: { ...value }, rounds: { ...rounds }, log }, broke = G.broken(g, live)[0]; frames.push(f);
      const running = g.tasks.filter(n => state[n] === "running"), waiting = g.tasks.filter(n => state[n] === "waiting");
      if (endless) { f.note = `Still going round after 10 rounds. ${endless}[rounds] = 3 would limit it`; f.bad = true; return frames; }
      if (broke) { f.note = `Rule broken: ${broke.text}`; f.bad = true; return frames; }
      if (running.length) { f.note = (loop.length ? `Round ${rounds[loop[0]]}: r` : "R") + `unning ${list(running)}` + (next.held.length ? `. Held back: ${list(next.held)}` : ""); continue; }
      f.bad = waiting.length > 0;
      f.note = f.bad ? `Stuck: ${list(waiting)} can never start` : "Finished: " + G.STATES.slice(2).map(s => [g.tasks.filter(n => state[n] === s).length, s]).filter(x => x[0]).map(x => x.join(" ")).join(", ");
      return frames;
    }
    return frames;
  }
  return { sim, read };
})();
if (typeof module !== "undefined") module.exports = Play;

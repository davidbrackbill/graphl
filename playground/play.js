/* Runs a graph in the page. Graph.advance decides what starts; this ends jobs and keeps every moment as a frame.
   sim: plays it forward in turns, with pretend exit codes. Each turn, everything running ends. A backoff takes
        one turn, standing in for the real wait. codes = {job: [first run, second run, ...]}; the last one repeats.
   live: runs it in real time. A job with a function of the same name in `code` runs that, in a worker of its own;
        the rest pretend. Waits and timeouts are real. */
const Play = (() => {
  const list = (xs) =>
    xs.length < 4 ? xs.join(", ") : xs.slice(0, 3).join(", ") + ` and ${xs.length - 3} more`;
  const pick = (codes, a) => {
    const mine = codes[a.job] || [0];
    return mine[Math.min(a.n, mine.length) - 1];
  };
  const finish = (a, code) => Object.assign(a, { code, state: code ? "fail" : "pass" });

  /** What the page shows for one moment. */
  function frame(g, run) {
    const going = Graph.active(g, run);
    const running = going.filter((a) => a.state === "running");
    const rested = going.filter((a) => a.state === "backoff");
    const f = {
      log: [...(run.frames.at(-1)?.log ?? [])],
      state: Graph.states(g, run),
      codes: Graph.codes(g, run),
      wait: Object.fromEntries(rested.map((a) => [a.job, a.wait])),
    };
    if (Graph.finished(g, run)) {
      const v = Graph.verdict(g, run);
      f.bad = v.code !== 0;
      f.note = Graph.summary(v);
      f.log.push(`graph ended with ${v.code}`);
      return f;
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
    const note = [
      running.length && `running ${list(running.map(name))}`,
      rested.length && `waiting ${list(rested.map((a) => `${a.wait} to retry ${a.job}`))}`,
    ];
    f.note = note.filter(Boolean).join(", ");
    f.note = f.note.slice(0, 1).toUpperCase() + f.note.slice(1);
    return f;
  }

  function sim(g, codes = {}) {
    const run = Graph.fresh();
    Graph.advance(g, run);
    const frames = [frame(g, run)];
    while (!Graph.finished(g, run) && frames.length < 500) {
      const going = Graph.active(g, run);
      const running = going.filter((a) => a.state === "running");
      for (const a of running) finish(a, pick(codes, a));
      Graph.advance(
        g,
        run,
        running,
        going.filter((a) => a.state === "backoff"),
      );
      frames.push(frame(g, run));
    }
    return { frames, run };
  }

  /** The jobs that have a function in some code. Only ones that start a line count. */
  function real(g, code) {
    const found =
      /^(?:export\s+)?(?:(?:async\s+)?function\s*\*?\s*(\w+)|(?:const|let|var)\s+(\w+)\s*=\s*(?:async\b|function\b|\(|\w+\s*=>))/gm;
    const names = new Set([...code.matchAll(found)].map((m) => m[1] || m[2]));
    return g.tasks.filter((n) => names.has(n) && !g.jobs.get(n).holds);
  }

  // Goes on the first line of a worker, so that line numbers in errors stay right.
  const BEFORE = `self.__post=self.postMessage.bind(self);self.exit=(c=0)=>{__post({exit:c&255});throw{__exit:1}};self.__text=x=>{if(typeof x==="string")return x;if(x instanceof Error)return x.message;try{return JSON.stringify(x)??String(x)}catch{return String(x)}};for(const k of["log","info","debug","warn","error"])console[k]=(...a)=>__post({log:a.map(__text).join(" "),bad:k==="error"||k==="warn"});`;
  const after = (n) => `
self.onmessage=async({data:__in})=>{try{const __out=await ${n}(__in.results,__in.run);try{__post({value:__out,text:__out===undefined?"":__text(__out)})}catch{__post({error:"${n} returned something that can't be passed on"})}}catch(__e){if(!__e?.__exit)__post({error:String(__e?.message??__e)})}};__post({ready:1});`;

  /** Browsers don't say what's wrong with a worker's code when it can't be read, so find out here. */
  function mistake(code) {
    try {
      if (!/^\s*(import|export)\b/m.test(code)) new Function(`return async () => {${code}\n}`);
    } catch (e) {
      if (e instanceof SyntaxError) return `There's a mistake in the code: ${e.message}`;
    }
    return "The code couldn't load. Check for a mistake, or an import that's blocked";
  }

  /** Runs one function. Resolves to {code, value, said}. */
  function call(n, code, input, timeout, say, workers) {
    return new Promise((done) => {
      const url = URL.createObjectURL(
        new Blob([BEFORE + code + after(n)], { type: "text/javascript" }),
      );
      const w = new Worker(url, { type: "module" });
      let said = "";
      let clock;
      const end = (code, value, why) => {
        clearTimeout(clock);
        w.terminate();
        workers.delete(w);
        URL.revokeObjectURL(url);
        if (why) say(why, code !== 0);
        done({ code, value, said: why || said });
      };
      workers.add(w);
      if (timeout)
        clock = setTimeout(
          () => end(124, undefined, `stopped after ${timeout}`),
          Graph.seconds(timeout) * 1000,
        );
      w.onerror = (e) => {
        e.preventDefault();
        end(
          1,
          undefined,
          e.message ? `${e.message}${e.lineno ? ` (line ${e.lineno})` : ""}` : mistake(code),
        );
      };
      w.onmessage = ({ data: m }) => {
        if (m.ready) w.postMessage(input);
        else if ("log" in m) say((said = m.log), m.bad);
        else if ("exit" in m) end(m.exit, undefined, m.exit ? `exit ${m.exit}` : "");
        else if ("error" in m) end(1, undefined, m.error);
        else
          end(
            0,
            m.value,
            m.text && `returned ${m.text.length > 300 ? m.text.slice(0, 299) + "…" : m.text}`,
          );
      };
    });
  }

  /** onframe(frames, run) after every change; onsay(job, n, text, bad) for what a job prints. */
  function live(g, { code, codes = {}, onframe, onsay }) {
    const run = Graph.fresh();
    const frames = [];
    const workers = new Set();
    const results = {};
    const have = new Set(real(g, code));
    let stopped = false;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    async function work(a) {
      a.began = Date.now();
      let end = { code: pick(codes, a) };
      if (!have.has(a.job)) await sleep(500);
      else {
        const { scope, timeout } = g.jobs.get(a.job);
        const about = { try: a.try, chainTry: (scope && Graph.current(run, scope).try) || 1 };
        end = await call(
          a.job,
          code,
          { results, run: about },
          timeout,
          (t, bad) => onsay(a.job, a.n, t, bad),
          workers,
        );
        results[a.job] = end.code ? { code: end.code, error: end.said } : end.value;
      }
      a.ended = Date.now();
      if (end.said) a.said = end.said;
      if (!stopped) move([finish(a, end.code)], []);
    }
    function move(ended, rested) {
      for (const a of Graph.advance(g, run, ended, rested))
        if (a.state === "running") work(a);
        else sleep(Graph.seconds(a.wait) * 1000).then(() => stopped || move([], [a]));
      frames.push(frame(g, run));
      onframe(frames, run);
    }
    move([], []);
    return {
      stop() {
        stopped = true;
        workers.forEach((w) => w.terminate());
      },
    };
  }
  return { frame, live, real, sim };
})();
if (typeof module !== "undefined") module.exports = Play;

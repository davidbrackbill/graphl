# Graphula

Describe a job as a graph, check every possible run of it, run it on one machine and watch it.

```text
check_ci[status == broken] >> patch >> test >> review
{test[fail] review[verdict == reject]} >> patch
patch[rounds] = 3

review[verdict == approve & risk < 4] >> merge
{review fail} >> tell_me
```

![A run that took three rounds](example-run.svg)

    bun install
    bun src/cli.ts run ci.graph              or, after bun run build: dist/graphula run ci.graph
    SCENARIO=always_rejected bun src/cli.ts run ci.graph
    bun src/cli.ts serve .                   the daemon: cron, watch, resume, and a page at http://localhost:4321
    bun src/cli.ts help
    bun test

`bun run build` makes one file, `dist/graphula`, that needs nothing installed. The scripts in `tasks/` are pretend; set
SCENARIO to healthy, fixed, tests_fail_once, rejected_once, long_road, always_rejected, tests_never_pass, risky,
reviewer_crashes, merge_conflict, gh_down or patch_hangs.

| File | What it does |
|---|---|
| `src/types.ts` | The shape of an expression, a graph and a run |
| `src/parse.ts`, `load.ts` | Text to graph |
| `src/evaluate.ts` | Answers questions |
| `src/step.ts` | Decides what happens next. Runs nothing itself |
| `src/mermaid.ts`, `chart.ts`, `mermaid-run.js` | Charts and playback |
| `src/alloy.ts` | The Alloy model |
| `src/run.ts`, `history.ts`, `settings.ts` | Carries out a run and writes it down |
| `src/daemon.ts`, `page.html` | Stays on, and shows runs |

The playground is in `playground/`. `bun run playground` builds the engine and chart player it needs; then open
`playground/index.html` through any local web server.

**Not done yet:** it has only run pretend tasks, only on Linux, and `ci.als` hasn't been opened in Alloy itself.

## Language

| Write | Meaning |
|---|---|
| `a >> b` | b starts once a passes, unless its answer matched a conditional edge: then it is "otherwise" |
| `a[pass] >> b` | b starts on every pass, whatever a answered |
| `a[fail] >> b` | b starts if a fails |
| `a[approve] >> b` | a answered `approve` |
| `a[< 80] >> b` | a answered a number under 80 |
| `a[score > 80] >> b`, `a[s.sec < 50]` | A field in a's JSON answer |
| `a[approved] >> b` | The field is there, and isn't false or empty |
| `a[x & y]`, `{a[x] b[y]}`, `a[{x y}]`, `a[!x]` | And, or, or, not |
| `fail >> b` | Anything failed (except b, and what follows it) |
| `*{a b}[pass]`, `{a b c}[approve] > 1` | All of them; at least two |
| `a = "command"` | What a does. With nothing set, it just passes |
| `a = pass`, `fail`, `word`, `72` | Don't run it, use this answer |
| An edge back to an earlier task | Go round again from there |
| `a[rounds] = 3` | At most three times in all |
| `etl = a >> b`, `jobs = {a b}` | Name a chain or a set |
| `{a b c}[running] < 3` | On its own line, a limit |
| `a[fail & reason == timeout]` | a failed, and its answer says why |
| `a[timeout] = "10m"` | The runner stops it after that, with the answer `{"reason": "timeout"}` |
| `a[backoff] = "5m"` | Wait before running it again. `{linear "1m"}` waits 1m, 2m, 3m; `{exponential "1m" "30m"}` waits 1m, 2m, 4m, up to 30m |
| `load[pass]@last >> load` | A question about the run before. `x@12` asks run 12, `x@"2026-12-20"` the run for that day |
| `{running waiting}@last == 0 >> a` | Don't start until the run before is over |
| `a[cron] = "0 6 * * *"` | With `graphula serve`: a run at each time. After a gap, only the latest one missed |
| `a[watch] = "inbox/*.csv"` | With `graphula serve`: a run for each new file, once |
| `a. .a a: :a ?` | Next, previous, all after, all before, "which tasks?" (for queries) |

## Tasks

Exit code 0 is a pass; anything else is a fail. The last line printed is the answer: JSON, a number or a word.
A task can fail and still answer. Without JSON of its own, a failure answers `{"reason": "exit", "code": 1}`.
A task gets `TASK`, `ROUND`, `RUN_FOR` (what the run is for: a day, or a file), `CHOICES` (the words its edges ask about) and `RUN_DIR`, which holds every task's latest
answer as `<task>.json` and its log as `<task>.log`.

## Checking with Alloy

`graphula alloy ci.graph 'merge[running]'` writes an Alloy 6 model of every possible run. Open it and choose Execute > Execute All.

- `my_query`: can your question ever be true? An instance is a run where it is; "no instance" means it can't be.
- `never_stuck`: a counterexample is a run that never ends, or leaves a task waiting.
- `keeps_rule_1`: a counterexample is a run that breaks that limit.
- `can_merge`: "no instance" means that task can never start.

Answers can be any JSON, so each task gets one atom per kind of answer its conditions can tell apart. The file lists them,
with an example of each. Order is modelled, clock time isn't: `backoff`, `timeout`, `cron` and `watch` are left out.
`x@last` can be any way a run could end. An answer matches one word at a time, unless a condition asks for two together.

# Graphl

Describe a job as a graph, run it on one machine and watch it.

```text
// From ci.graph, with the commands omitted
{ cron = "0 6 * * *" }

fix = patch >> test >> review
check_ci[1] >> fix >> merge
! >> tell_me

fix { tries = 3 }
```

![What happened in a run that went round three times](example-run.svg)

    bun install
    bun src/cli.ts check ci.graph           validate without starting a run
    bun src/cli.ts run check.graph           real: graphl's own types, tests and build
    SCENARIO=always_rejected bun src/cli.ts run ci.graph
    bun src/cli.ts chart ci.graph            what happened in each job, as Mermaid
    bun src/cli.ts serve .                   the daemon: cron, watch, resume, and a page at http://localhost:4321
    bun src/cli.ts help
    bun test

`bun run build` makes one file, `dist/grpl`, that needs nothing installed. The scripts in `tasks/`, which `ci.graph` uses,
are pretend; set SCENARIO to healthy, fixed, tests_fail_once, rejected_once, long_road, always_rejected, tests_never_pass,
risky, reviewer_crashes, merge_conflict, gh_down or patch_hangs.

| File | What it does |
|---|---|
| `src/types.ts` | The shape of a graph and a run |
| `src/parse.ts`, `load.ts`, `time.ts` | Text to graph |
| `src/when.ts` | Whether the left of a line holds, and questions |
| `src/step.ts` | Decides what happens next. Runs nothing itself |
| `src/mermaid.ts`, `chart.ts`, `mermaid-run.js` | Charts and playback |
| `src/run.ts`, `history.ts` | Carries out a run and writes it down |
| `src/daemon.ts`, `page.html` | Stays on, and shows runs |

The playground is in `playground/`, and uses the same engine. In its Code tab, a job runs the JavaScript function with its
name, in a worker of its own. `bun run playground` builds what it needs; then open `playground/index.html` through any
local web server. Every push to `main` puts it online at https://davidbrackbill.github.io/graphl/

## Language

| Write | Meaning |
|---|---|
| `a >> b` | When a passes, start b |
| `!a >> b` | When a has failed for good, after its last try |
| `a[3]`, `a[0 3]`, `a[]` | Catch 3, accept 0 or catch 3, or observe any exit |
| `{a b} >> c` | When both have passed |
| `!{a b} >> c` | As soon as one of them fails |
| `{a[] b[]} >> c` | When both are over, either way |
| `{a b c} > 1 >> d`, `!{a b c} > 1 >> d` | When more than one has passed; has failed. Also `>=` |
| `a >> {b c}` | Start both |
| `a >> 3` | The graph ends with 3 |
| `[] >> a`, `! >> a`, `[3] >> a`, `>> a` | Once the whole graph is over; has failed; ended with 3; passed |
| `work = a >> b` | A job made of jobs. Outside it, use only its name |

Each line works alone: with `a >> c` and `b >> c`, the first to pass starts c. It doesn't run twice. Lines only go
forward; to do something again, give it `tries`. A line ends where it ends, except inside `{ }`.

## Validation and settings

Run `grpl check file.graph` to compile without creating a run or executing commands. The CLI and daemon
use the same checks before launching any jobs. An invalid graph reports a line number and the CLI exits 2.
Every executable job needs a nonblank command, including the jobs inside a named chain. Write `x = "true"` for an intentional no-op. Jobs with no incoming edges start immediately.
A group can mention a given job only once per selector. Use `x[1 2]` for alternative exit codes.
The playground uses `sketch()` for jobs implemented by simulations or JavaScript.

Put graph settings in one optional unnamed block at the start. Choose at most one trigger, either
`cron` or `watch`. Both start the entire graph. Move triggers from older job blocks here.
The opening block can also set defaults for `tries`, `retry`, `backoff` and `timeout`.
Each command can override those defaults in its own block. Named chains have separate retry budgets.
They accept `tries`, `retry` and `backoff` and start over from the top.

```text
{
  cron = "0 8 * * 1-5"
  timeout = "30s"
}

{!scan@ scan} >> recovered
scan[1] >> empty

scan {
  run = "grep -F TODO notes.md"
  tries = 3
  retry = [2 124]
  backoff = "5s"
}
empty = "echo No open tasks"
recovered = "echo Found tasks after the previous scan failed or found none"
```

Here an empty list (exit 1) goes directly to `empty`. Only a read error (2) or timeout (124) gets another try.

| Setting | Meaning |
|---|---|
| `run = "command"` | The same as `test = "command"` |
| `tries = 3` | Three goes in all. 1 unless you set it |
| `retry = [2 124]` | Only retry these nonzero codes (1–255). Omit to retry all failures. The limit is still `tries` |
| `backoff = "5m"` | Wait before each new try. `linear "1m"` waits 1m, 2m, 3m; `exponential "1m" "30m"` waits 1m, 2m, 4m, up to 30m |
| `timeout = "10m"` | Ask it to stop after that, and make it stop 5s later. It ends with 124 |
| `cron = "0 6 * * *"` | Opening block only. With `grpl serve`, a run at each time. After a gap, only the latest one missed |
| `watch = "inbox/*.csv"` | Opening block only. With `grpl serve`, a run per new filename |

Watched files are treated as immutable. The key is the path relative to the graph directory, stored as
`RUN_FOR`. Replacing a file under the same name does not trigger another run, even after failure or
a daemon restart, while history is retained. Finish writing under a temporary name, then rename it to a
fresh matching name. Use `again` to retry a failed run.

## Run history

| Question | Meaning |
|---|---|
| `grpl history ci.graph` | List runs and their numbers |
| `grpl ask ci.graph 'test@'` | Did test pass in the latest completed run? |
| `grpl ask ci.graph '{!test@prev test@}'` | Did test go from failing to passing? |
| `grpl ask ci.graph 'test[124]@3'` | Did test time out or otherwise return 124 in run 3? |
| `grpl ask ci.graph '!@'` | Did the last completed graph fail, including its final handlers? |

Use `@` (also written `@last`) for the most recent completed run and `@prev` for the one before it, in run-number order.
`@3` selects absolute run 3. Stopped and unfinished runs are skipped. Completed simulations count.
A missing result matches nothing, even `!x@` or `x[]@`. Questions return 0 for yes, 1 for no
and 2 for errors, including an empty run list. In `ask`, `--for` filters the history before selection.

In a graph, history references are read-only inputs on the left of a top-level arrow. The runner saves
their values from the graph's completed runs before it starts the new run, regardless of `RUN_FOR`.
They stay fixed on `resume` and `again`. A past failure can trigger a job without failing today's run.
Historical jobs must exist in the current graph. Run history requires the CLI.

`resume` and `again` retain simulations supplied with `--set`. Supply a new `--set` to change a simulated
outcome. Start a fresh run to return to live commands. These commands reject a changed graph file or a
legacy run without a source hash. The check covers the graph text only. Referenced scripts and inputs
can still change.

## How a graph ends

An explicit exit code catches the matching failure when its edge fires. The original result is still
visible to other conditions, logs and queries. A catch does not need a trailing `>> 0`.

```text
python = changed_python[1] >> test_python
js = changed_js[1] >> test_js
{python js} >> deploy
```

Here each detector returns 0 for no changes, 1 for changes, or another code for an error.
With no changes the chain passes immediately. With changes the test decides the result.
If the test fails with 7, the chain returns 7.

| Edge | Effect |
|---|---|
| `fetch[124] >> recover` | Catch 124. A failure in recover still counts. |
| `fetch[124] >> report >> 124` | Catch 124 and raise it again if report passes. |
| `fetch[124] >> 3` | Translate 124 to 3. |
| `!fetch >> notify` or `fetch[] >> log` | Observe the result without catching it. |
| `!fetch >> recover >> 0` | Resolve the failure only if recover passes. |

A join such as `{a[1] b} >> c` catches 1 only if it starts c. If b fails or another line already
started c, the join catches nothing. A quorum catches only explicit matches present when it fires.
Retries run before matching. Queries and historical references never catch a current failure.

A graph, or a named chain, ends with the first of these:

1. A number other than 0 that a line reached
2. The code of the first unhandled failure. A numeric ending covers the failures that led to it
3. 0

Whole-graph handlers all see the same main result. `[3] >> recover` catches a main result of 3.
`! >> notify` and `[] >> cleanup` observe it. A numeric ending in a handler overrides the main result.
Otherwise a handler's failure counts if the main result passed or was caught.

`grpl` exits with the graph's code, so a graph can be a job in another: `release = "grpl run release.graph"`,
then `release[3] >> open_ticket`. `grpl` itself uses 2 for a graph that never started, such as one with a mistake in
it, and 130 when you stop it. A job that ends with 2 looks the same from outside.

`grpl serve` runs one run of each graph at a time.

## Jobs

Exit code 0 is a pass; anything else is a fail. A job gets `JOB`, `TRY`, `TRIES`, `CHAIN_TRY` (which try the chain
around it is on), `RUN_FOR` (what the run is for: a day, or a file) and `RUN_DIR`, which holds each job's latest output
as `<job>.log`, and every run's as `<job>.1.log`, `<job>.2.log` and so on. Jobs can read each other's.

Each run's folder also gets `run.mmd` and `run.svg`, which say what happened on every try of every job, and `replay.mmd`
and `replay.svg`, which play it back. `run.mmd` is kept up to date while the run goes on.

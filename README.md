# Graphl

Describe a job as a graph, run it on one machine and watch it.

```text
fix = patch >> test >> review
check_ci[1] >> fix >> merge >> 0
! >> tell_me

fix { tries = 3 }
```

![What happened in a run that went round three times](example-run.svg)

    bun install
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
| `a[3]`, `a[0 3]`, `a[]` | a ended with 3; with 0 or 3; with anything |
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

Settings go in one block per job. A named chain takes `tries` and `backoff`, and is tried again from the top.

`test = "bun test"` says what a job does. With no command, it just passes. The rest goes in a block, and the command can
go there too:

| Setting | Meaning |
|---|---|
| `run = "command"` | The same as `test = "command"` |
| `tries = 3` | Three goes in all. 1 unless you set it |
| `backoff = "5m"` | Wait before each new try. `linear "1m"` waits 1m, 2m, 3m; `exponential "1m" "30m"` waits 1m, 2m, 4m, up to 30m |
| `timeout = "10m"` | Ask it to stop after that, and make it stop 5s later. It ends with 124 |
| `cron = "0 6 * * *"` | With `grpl serve`: a run at each time. After a gap, only the latest one missed |
| `watch = "inbox/*.csv"` | With `grpl serve`: a run for each new file, once |

## How a graph ends

A failure stays a failure unless its line ends with a number. A graph, or a named chain, ends with the first of these:

1. A number other than 0 that a line reached
2. The code of the first failure that no number covers. A number covers the failures that led to it
3. 0

Lines about the whole graph start once everything else is over. They don't change its code, unless they end with a
number, or fail when nothing else did.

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

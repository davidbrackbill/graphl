# Graphl

Describe a job as a graph, run it on one machine and watch it.

```text
!{check_ci test review} >> patch >> test >> review >> merge
!{patch merge} >> tell_me

patch { tries = 3 }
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
risky, reviewer_crashes, merge_conflict or patch_hangs.

| File | What it does |
|---|---|
| `src/types.ts` | The shape of a condition, a graph and a run |
| `src/parse.ts`, `load.ts`, `time.ts` | Text to graph |
| `src/when.ts` | Whether a condition holds, and questions |
| `src/step.ts` | Decides what happens next. Runs nothing itself |
| `src/mermaid.ts`, `chart.ts`, `mermaid-run.js` | Charts and playback |
| `src/run.ts`, `history.ts` | Carries out a run and writes it down |
| `src/daemon.ts`, `page.html` | Stays on, and shows runs |

The playground is in `playground/`, and uses the same engine. `bun run playground` builds what it needs; then open
`playground/index.html` through any local web server.

## Language

| Write | Meaning |
|---|---|
| `a >> b` | When a passes, start b |
| `!a >> b` | When a fails |
| `a \| b >> c` | When either passes |
| `{a b} >> c` | When both have passed |
| `!{a b} >> c` | As soon as one of them fails |
| `{!a !b} >> c` | When both have failed |
| `{a b c} > 1 >> d`, `!{a b c} > 1 >> d` | When more than one has passed; has failed. Also `>=` |
| `a >> {b c}` | Start both |
| `a[2] >> b` | a ended with exit code 2 |
| `a[risk < 4] >> b`, `!a[why == slow] >> b` | a passed, or failed, and its JSON matches. `== != < <= > >= & \| !`, and `x.y` for a field inside a field |

Each line works alone: with `a >> c` and `b >> c`, the first to pass starts c. It doesn't run twice.

Settings go in one block per job:

| Setting | Meaning |
|---|---|
| `run = "command"` | What the job does. With nothing set, it just passes |
| `tries = 3` | How many times it may run in all. 1 unless you set it |
| `backoff = "5m"` | Wait before each new try. `linear "1m"` waits 1m, 2m, 3m; `exponential "1m" "30m"` waits 1m, 2m, 4m, up to 30m |
| `timeout = "10m"` | Stop it after that, with exit code 124 |
| `when = {b !c}` | Must also hold before any line starts the job |
| `cron = "0 6 * * *"` | With `grpl serve`: a run at each time. After a gap, only the latest one missed |
| `watch = "inbox/*.csv"` | With `grpl serve`: a run for each new file, once |

## How it runs

- A job runs again only when a loop leads back to it. Going round clears the results of the rest of that loop, once
  anything in it that is still running has finished. Jobs outside the loop keep theirs.
- When a loop comes back but the tries are used up, the job fails and is logged as `exhausted`. `!a` lines still start,
  but the run fails.
- Any other failure fails the run only if no line reacts to it.
- A job that no line started just never ran.
- `grpl serve` runs one run of each graph at a time.

## Jobs

Exit code 0 is a pass; anything else is a fail. If the last line printed is a JSON object, conditions can ask about it.
A job gets `JOB`, `TRY`, `TRIES`, `RUN_FOR` (what the run is for: a day, or a file) and `RUN_DIR`, which holds each
job's latest JSON as `<job>.json`, its latest output as `<job>.log` and every try's as `<job>.<try>.log`.

Each run's folder also gets `run.mmd` and `run.svg`, which say what happened on every try of every job, and `replay.mmd`
and `replay.svg`, which play it back. `run.mmd` is kept up to date while the run goes on.

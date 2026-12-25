# To do

## Decide: do we need Alloy at all?

What we know so far, for `ci.graph`:

| | Alloy 6.2 | Walking every state ourselves |
|---|---|---|
| Time | about 76 seconds | under 1 second (792 states) |
| Needs | Java and a 21 MB download | nothing |
| Finds | the same answer | the same answer |

The walker is the test stand-in, `test/alloy-model.cjs`. It isn't a command yet.

- [ ] Choose one:
  - Drop Alloy, and turn the walker into a real command
  - Use the walker day to day, and keep the Alloy export as a second opinion
  - Keep Alloy as the checker, and make it faster
- [ ] Before choosing, see how the walker copes with a much bigger graph. States can multiply quickly

## If Alloy stays

- [ ] Fix the export: Alloy rejects 8 of 11 test graphs, because `next` is also a name of its own. `ci.graph` is fine
- [ ] Don't let task names clash with Alloy's other built-in names, such as `add`, `max` and `zero`
- [ ] Finish running Alloy from `grpl alloy`, with answers in plain words
- [ ] Compare Alloy with the walker on every test graph
- [ ] Find out where the 76 seconds go

## Make it real

- [ ] Swap the pretend scripts in `tasks/` for real ones, one at a time: check CI, patch with Claude Code, test, review with Codex, merge, tell me
- [ ] Try it on a throwaway repo first, with merging switched off
- [ ] Leave `grpl serve` running for a week on a daily schedule
- [ ] Try it on macOS. It has only run on Linux

## Tidy up

- [ ] Check that the exported Mermaid charts show properly on GitHub
- [ ] Rename the playground page, which is still called "Graph language"
- [ ] Update the README once Alloy is decided: it says the export has never been opened in Alloy

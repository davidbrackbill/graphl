# To do

## Left out for now

- [ ] The Alloy export. It was written for the old language; it and the state walker are in git before `claude/simpler-language`
- [ ] At most N running at once
- [ ] Questions about other runs, such as `x@last`

- [ ] A named chain inside another, or over several lines
- [ ] `timeout` on a named chain
- [ ] Giving up early on some exit codes, instead of using every try

## To decide

- [ ] A job that ends with 2 looks the same from outside as a graph that never started

## Make it real

- [ ] Swap the pretend scripts in `tasks/` for real ones, one at a time: check CI, patch with Claude Code, test, review with Codex, merge, tell me
- [ ] Try it on a throwaway repo first, with merging switched off
- [ ] Leave `grpl serve` running for a week on a daily schedule
- [ ] Try it on macOS. It has only run on Linux

## Tidy up

- [ ] Check that the exported Mermaid charts show properly on GitHub
- [ ] Rename the playground page, which is still called "Graph language"

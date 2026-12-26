# Graphl

Model a graph of Boolean decisions, draw it in Mermaid and check which combinations of answers are possible.

[Open the playground](https://davidbrackbill.github.io/graphl/)

```graph
build >> {lint test}
{lint test} >> deploy
!{lint test} >> revise
```

Choose **Build checks** in the playground. Set `build` to true and `test` to false. You can now choose an answer for `revise`, even if `lint` is still unanswered.

Try three queries.

- `:deploy` highlights every ancestor of `deploy`.
- `{deploy !test}` asks whether deploy is true and test is false in the current scenario.
- Press **Possible?** on that condition to search across the whole model. This example makes it impossible.

Now switch to **Either check**. It has the same ancestors, but separate arrows let either check enable deployment. Ask `{deploy !test}` again and choose **Show scenario** to see how it can happen.

## Language

A node with no incoming arrows is ready immediately. Each ready node can answer true or false once. Until it answers, neither branch matches. Once a condition matches it stays matched. Multiple arrows into a node are alternatives. A graph has no overall verdict.

| Write | Meaning |
|---|---|
| `a >> b` | b becomes ready when a is true |
| `!a >> c` | c becomes ready when a is false |
| `a >> {b c}` | Both b and c become ready |
| `{a b} >> c` | Both must be true |
| `{a !b} >> c` | a must be true and b false |
| `!{a b} >> c` | At least one must be false |
| `{a b c} >= 2 >> d` | At least two must be true. Equivalent to `> 1` |
| `!{a b c} >= 2 >> d` | At least two must be false |
| `// text` | Comment through the end of the line |

Write `a >> b` and `!a >> b` on separate lines if either answer should enable b. A node that is never reached has no answer. Cycles and repeated names within a group are errors.

### Named chains

```graph
checks = compile >> test
approved >> checks >> publish
!checks >> revise
```

An arrow into `checks` enters at `compile`. The name `checks` takes the answer of the final stage, `test`. If `compile` is false, `test` stays unanswered and neither outgoing branch of `checks` matches. A final group is true when all members are true and false when any member is false.

Chain names are derived nodes, shown with rounded ends and dashed inputs. Refer to a chain by name outside its definition. Queries can inspect its members directly. Chains are single-line and cannot nest.

## Queries and diagrams

| Query | Returns |
|---|---|
| `.deploy` | Immediate predecessors |
| `build.` | Immediate successors |
| `:deploy` | All ancestors |
| `build:` | All descendants |
| Any condition from the left of an arrow | Whether the current answers match |

Click a diagram node to highlight its ancestors. **Save SVG** saves the picture. **Export** offers Mermaid source with the current highlights or an Alloy 6 model. **Copy link** includes the graph, query and scenario in the URL fragment.

**Possible?** searches for a scenario matching a Boolean condition. Each reachable node can independently answer either way. Because answers are permanent and the graph is acyclic, exploring in topological order covers every possible combination. The search stops after 10,000 partial assignments and reports a limit if the question is still open.

For a separate check, enter a condition and export **Alloy 6**. Open the file in [Alloy](https://alloytools.org/) and execute `possible`. An instance gives a complete scenario that satisfies the condition. The `reach_*` commands ask if individual nodes can receive either answer. The export models the whole graph, independent of your selected answers. It describes final assignments, without timing or execution order.

## Local use

Install [Bun](https://bun.sh/) and run `bun install --frozen-lockfile`. Use `bun run build` for the standalone CLI.

```sh
dist/grpl check ci.graph
dist/grpl ask ci.graph ':deploy'
dist/grpl possible ci.graph '{deploy !test}'
dist/grpl chart ci.graph ':deploy' > diagram.mmd
dist/grpl alloy ci.graph '{deploy !test}' > model.als
```

The playground and CLI use the same TypeScript library.

```ts
import { load, evaluate, query, mermaid } from "./src/index.ts"

const graph = load("weekend >> relax\n!weekend >> work")
const state = evaluate(graph, { weekend: false })
console.log(state.ready) // ["work"]
const { nodes } = query(graph, ":work", state.values)
console.log(mermaid(graph, state, nodes))
```

Run `bun test` and `bun run types` to check changes. Build the playground with `bun run playground` and serve `dist/pages` with any static server.

## Migrating from the runner

The [last runner revision](https://github.com/davidbrackbill/graphl/tree/47656c6a72f804ac785f483733aef54cc8529c25) remains in Git history. Graphl 0.2 removes command execution, schedules, retry settings, history selectors, graph exit codes and catch handlers. Existing run files are left alone.

Remove command and configuration blocks. Replace numeric filters with named Boolean questions, for example `ci_broken >> fix`. If a check can also be unavailable, model availability as its own decision. Remove graph-wide handlers and express their conditions with explicit nodes.

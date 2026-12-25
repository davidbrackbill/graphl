// The playground page loads this as a plain script: npm run playground
import * as Graph from "./index.ts";
(globalThis as unknown as { Graph: typeof Graph }).Graph = Graph;

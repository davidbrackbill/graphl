export const STATES = ["waiting", "running", "pass", "fail", "skipped", "blocked"] as const;
export type State = (typeof STATES)[number];
export const isState = (x: unknown): x is State => STATES.includes(x as State);

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
/** Which run a question is about: the one before, a run number, or what the run was for. */
export type RunRef = "last" | number | string;
export type Compare = "==" | ">" | "<";

/** An expression. `a` is what it works on; filters are the ones written in [ ]. */
export type Filter =
  | { op: "test"; a: Expr; path: string[]; c: Compare; v: Value }      // [x > 3]
  | { op: "look"; a: Expr; path: string[] }                            // [word], [field], [fail]
  | { op: "not"; a: Expr; keep: Filter }                               // [!x]
  | { op: "any"; a: Expr; items: Filter[] }                            // [{x y}]
  | { op: "in"; a: Expr; by: Expr };                                   // [.b]
export type Expr =
  | Filter
  | { op: "?" }
  | { op: "name"; v: string }
  | { op: "else"; v: string }                                          // this task, if its answer matched no conditional edge
  | { op: "set"; items: Expr[] }
  | { op: "next" | "prev"; all?: boolean; a: Expr }
  | { op: "&" | "-"; a: Expr; b: Expr }
  | { op: "at"; a: Expr; run: RunRef }
  | { op: "*"; a: Filter }
  | { op: "count"; c: Compare; a: Expr; n: number }
  | { op: "same"; a: Expr; b: Expr };
export type Value = number | string | (number | string)[];

export interface Condition { plain: boolean; e: Expr; src: string[] }
export interface Edge { a: string; b: string; label: string }
export interface Rule { line: number; e: Expr; text: string }
/** What a task does: run a command, or simply have this answer. */
export type Does = { run: string; is?: undefined } | { is: number | string; run?: undefined };

export interface Graph {
  tasks: string[];
  names: Map<string, Expr>;
  groups: Map<string, Expr[]>;
  rules: Rule[];
  does: Map<string, Does>;
  tables: Map<string, Map<string, Value>>;
  next: Map<string, string[]>;
  prev: Map<string, string[]>;
  edges: Edge[];
  /** For each task, what must be true for it to start. */
  when: Map<string, Condition[]>;
  /** For each task, the backward edges that send the run round again from it. */
  back: Map<string, Condition[]>;
}

/** Where a run is. */
export interface Live {
  state?: Record<string, State>;
  value?: Record<string, Json>;
  rounds?: Record<string, number>;
  going?: boolean;
  at?: (run: RunRef) => Live | undefined;
}
export interface Tasks { kind: "tasks"; items: string[]; path?: string[]; shows?: Record<string, { state: State; value?: Json }> }
export interface Values { kind: "values"; items: (number | string)[] }
export type Answer = boolean | Tasks | Values;

export interface Step {
  start: string[]; skipped: string[]; blocked: string[];
  /** Could start, but a limit says not yet. */
  held: string[];
  /** Waiting for another run to end. */
  waits: string[];
  again: { to: string; tasks: string[] }[];
}

/** The expressions directly inside one. */
export function kids(e: Expr): Expr[] {
  switch (e.op) {
    case "?": case "name": case "else": return [];
    case "set": return e.items;
    case "not": return [e.a, e.keep];
    case "any": return [e.a, ...e.items];
    case "in": return [e.a, e.by];
    case "&": case "-": case "same": return [e.a, e.b];
    default: return [e.a];
  }
}
export const name = (v: string): Expr => ({ op: "name", v });
export const setOf = (xs: string[]): Expr => ({ op: "set", items: xs.map(name) });
export const isFilter = (e: Expr): e is Filter => ["test", "look", "not", "any", "in"].includes(e.op);

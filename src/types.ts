export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** What's inside a job's [ ]: its exit code, or questions about its JSON. */
export type Test =
  | { op: "code"; v: number }
  | { op: "has"; path: string[] }
  | { op: "is"; path: string[]; c: string; v: string | number }
  | { op: "not"; a: Test }
  | { op: "all"; items: Test[] }
  | { op: "any"; items: Test[] };

/** What's left of >>. "some" needs at least n of its items. */
export type When =
  | { op: "job"; v: string; fail: boolean; test?: Test; line: number }
  | { op: "all" | "any"; items: When[]; group?: boolean }
  | { op: "some"; items: When[]; n: number; group?: boolean };

export interface Backoff {
  how: "fixed" | "linear" | "exponential";
  first: string;
  most?: string;
}
export interface Job {
  tries: number;
  run?: string;
  timeout?: string;
  backoff?: Backoff;
  cron?: string;
  watch?: string;
}
export interface Line {
  when: When;
  to: string;
}
export interface Edge {
  a: string;
  b: string;
  label: string;
}

export interface Graph {
  tasks: string[];
  jobs: Map<string, Job>;
  lines: Line[];
  edges: Edge[];
  next: Map<string, Set<string>>;
  prev: Map<string, Set<string>>;
  /** Everything that can follow each job. */
  after: Map<string, Set<string>>;
  /** Jobs that start by themselves. */
  first: string[];
}

export type State = "waiting" | "backoff" | "running" | "pass" | "fail";
export interface End {
  state: State;
  code?: number;
  json?: Json;
}
export type Ends = Record<string, End | undefined>;

/** One go at a job. */
export interface Attempt extends End {
  id: number;
  job: string;
  try: number;
  /** Every attempt that led to this one, however far back. */
  from: number[];
  /** Some line reacted to how it ended. */
  seen?: boolean;
  /** It never ran: a loop came back, but the tries were used up. */
  spent?: boolean;
  /** Its backoff, such as "2m". */
  wait?: string;
  /** When that wait is over. */
  due?: number;
  began?: number;
  ended?: number;
  /** The last thing it printed, or why it was stopped. */
  said?: string;
}
/** One moment of a run: what changed, and which edges fired. */
export interface Frame {
  log: string[];
  set: Record<string, { state: State; text?: string }>;
  fired: [string, string][];
}

/** Where a run is. Plain JSON, so it can be saved and picked up again. */
export interface Progress {
  attempts: Attempt[];
  /** The attempt that counts for each job. Going round a loop clears the rest of the loop. */
  now: Record<string, number>;
  last: Record<string, number>;
  tries: Record<string, number>;
  /** Loops waiting for the rest of the loop to finish. */
  later: { to: string; causes: number[] }[];
  frames: Frame[];
}

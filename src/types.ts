/** One job, and the codes it has to end with. No name means the whole graph. */
export interface Term {
  job: string;
  codes: number[];
  /** Any code but these. !a is any but 0, and a[] is any but none. */
  not: boolean;
}
/** What's left of >>. At least `need` of its terms have to hold. */
export interface When {
  terms: Term[];
  need: number;
  group: boolean;
}
/** Starts a job, or ends the graph with a number. `scope` is the named chain it's in, or "". */
export interface Line {
  when: When;
  to?: string;
  end?: number;
  scope: string;
}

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
  retry?: number[];
  /** The named chain this job is in. */
  scope: string;
  /** For a named chain, the jobs in it. */
  holds?: string[];
}
export interface Edge {
  a: string;
  b: string;
  label: string;
}
export interface Settings extends Partial<Pick<Job, "tries" | "retry" | "backoff" | "timeout">> {
  cron?: string;
  watch?: string;
}
export interface Graph {
  settings: Settings;
  history: string[];
  /** Jobs and named chains, in the order they're written. */
  tasks: string[];
  jobs: Map<string, Job>;
  lines: Line[];
  edges: Edge[];
  next: Map<string, Set<string>>;
  prev: Map<string, Set<string>>;
  /** Everything that can follow each job. */
  after: Map<string, Set<string>>;
}

export type State = "waiting" | "backoff" | "running" | "pass" | "fail";
/** One go at a job, or at a named chain. */
export interface Attempt {
  id: number;
  job: string;
  /** Which try this is. Starts from 1 again when the chain around it does. */
  try: number;
  /** Which run of this job it is, counting every try of the chain around it. Names its log. */
  n: number;
  state: State;
  code?: number;
  /** Every attempt that led to this one, however far back. */
  from: number[];
  /** Direct failures explicitly matched by the edge that started this job. */
  catches?: number[];
  /** Its place in the order things ended. */
  order?: number;
  /** How long it waits before starting, such as "2m", and when that's over. */
  wait?: string;
  due?: number;
  began?: number;
  ended?: number;
  /** The most telling thing it printed, or why it was stopped. */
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
  /** Fixed at run creation, including across resume and again. */
  history?: Record<string, number | undefined>;
  attempts: Attempt[];
  /** The attempt that counts for each job. */
  now: Record<string, number>;
  /** Lines that ended their graph or chain with a number, and the attempts that led there. */
  reached: { line: number; end: number; scope: string; from: number[] }[];
  /** Set once everything but lines about the whole graph is done: its code, and where that part ended. */
  over?: { code: number; attempts: number; reached: number; caught?: boolean };
  frames: Frame[];
}

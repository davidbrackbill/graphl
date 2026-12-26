export interface Term {
  name: string;
  value: boolean;
}

/** A guard holds when at least need terms match. */
export interface Guard {
  terms: Term[];
  need: number;
}

export interface Graph {
  names: string[];
  order: string[];
  /** Incoming guards are alternatives. An empty list marks a root. */
  inputs: Map<string, Guard[]>;
  /** A named chain exposes the outcome of its final stage. */
  outputs: Map<string, string[]>;
  next: Map<string, Set<string>>;
  prev: Map<string, Set<string>>;
}

export type Values = Record<string, boolean>;
export interface State {
  values: Values;
  ready: string[];
}

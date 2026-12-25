// The values in a graph that this runner acts on: timeout, backoff, cron and watch.
import type { Graph, Value } from "./types.ts";

const many = (v?: Value) => v === undefined ? [] : [v].flat();
export const setting = (g: Graph, what: string, n: string) => g.tables.get(what)?.get(n);
export const settings = (g: Graph, what: string) => g.tasks.flatMap(n => many(setting(g, what, n)));

export function seconds(v: Value): number {
  const m = /^(\d+(?:\.\d+)?)\s*([smh]?)$/.exec(String(v));
  if (!m) throw Error(`Can't read "${v}" as a time. Try "10m"`);
  return +m[1] * { s: 1, m: 60, h: 3600 }[(m[2] || "s") as "s" | "m" | "h"];
}
/** How long to wait before going round the k-th time: "5m", {linear "1m"} or {exponential "1m" "30m"}. */
export function pause(v: Value, k: number): number {
  const [how, first, most] = Array.isArray(v) ? v : ["fixed", v];
  if (!["fixed", "linear", "exponential"].includes(String(how)) || first === undefined) throw Error('backoff is a time, {linear "1m"} or {exponential "1m"}');
  return Math.min(seconds(first) * (how === "linear" ? k : how === "exponential" ? 2 ** (k - 1) : 1), most === undefined ? Infinity : seconds(most));
}
/** A test for whether a cron string names this minute. */
export function cron(text: Value): (t: Date) => boolean {
  const f = String(text).trim().split(/\s+/);
  if (f.length !== 5) throw Error(`"${text}" isn't a cron string: it needs five parts`);
  const fits = (part: string, lo: number, hi: number) => new Set(part.split(",").flatMap(p => {
    const m = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(p); if (!m) throw Error(`Can't read "${p}" in cron "${text}"`);
    const a = m[1] === "*" ? lo : +m[1], b = m[2] ? +m[2] : m[1] === "*" || m[3] ? hi : a, by = +(m[3] || 1), out: number[] = [];
    if (a < lo || b > hi || !by) throw Error(`"${p}" is out of range in cron "${text}"`);
    for (let i = a; i <= b; i += by) out.push(i); return out;
  }));
  const mi = fits(f[0], 0, 59), h = fits(f[1], 0, 23), d = fits(f[2], 1, 31), mo = fits(f[3], 1, 12), w = fits(f[4], 0, 7); if (w.has(7)) w.add(0);
  return t => mi.has(t.getMinutes()) && h.has(t.getHours()) && mo.has(t.getMonth() + 1) && (f[2] !== "*" && f[4] !== "*" ? d.has(t.getDate()) || w.has(t.getDay()) : d.has(t.getDate()) && w.has(t.getDay()));
}
/** Throws if any of them can't be read, before anything runs. */
export function check(g: Graph) {
  settings(g, "timeout").forEach(seconds); g.tables.get("backoff")?.forEach(v => pause(v, 1)); settings(g, "cron").forEach(cron);
}

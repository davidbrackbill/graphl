import type { Backoff } from "./types.ts";

const UNIT: Record<string, number> = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400 };
/** "1.5m" as [1.5, "m"], or undefined. */
export function time(s: string): [number, string] | undefined {
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(s);
  return m ? [+m[1], m[2]] : undefined;
}
export function seconds(s: string): number {
  const [n, u] = time(s)!;
  return n * UNIT[u];
}

/** How long to wait before a try, as text. "" for the first one, or without a backoff. */
export function pause(b: Backoff | undefined, k: number): string {
  if (!b || k < 2) return "";
  const [n, unit] = time(b.first)!,
    wait =
      +(n * (b.how === "exponential" ? 2 ** (k - 2) : b.how === "linear" ? k - 1 : 1)).toFixed(3) +
      unit;
  return b.most && seconds(wait) > seconds(b.most) ? b.most : wait;
}

/** A test for whether a cron string names this minute. */
export function cron(text: string): (t: Date) => boolean {
  const f = text.trim().split(/\s+/);
  if (f.length !== 5) throw Error(`"${text}" isn't a cron string: it needs five parts`);
  const fits = (part: string, lo: number, hi: number) =>
    new Set(
      part.split(",").flatMap((p) => {
        const m = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(p);
        if (!m) throw Error(`Can't read "${p}" in cron "${text}"`);
        const a = m[1] === "*" ? lo : +m[1],
          b = m[2] ? +m[2] : m[1] === "*" || m[3] ? hi : a,
          by = +(m[3] || 1),
          out: number[] = [];
        if (a < lo || b > hi || a > b || !Number.isSafeInteger(by) || !by)
          throw Error(`"${p}" is out of range in cron "${text}"`);
        for (let i = a; i <= b; i += by) out.push(i);
        return out;
      }),
    );
  const mi = fits(f[0], 0, 59),
    h = fits(f[1], 0, 23),
    d = fits(f[2], 1, 31),
    mo = fits(f[3], 1, 12),
    w = fits(f[4], 0, 7);
  if (w.has(7)) w.add(0);
  return (t) =>
    mi.has(t.getMinutes()) &&
    h.has(t.getHours()) &&
    mo.has(t.getMonth() + 1) &&
    (f[2] !== "*" && f[4] !== "*"
      ? d.has(t.getDate()) || w.has(t.getDay())
      : d.has(t.getDate()) && w.has(t.getDay()));
}

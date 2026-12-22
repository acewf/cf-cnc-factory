export function round(x: number, digits = 0): number {
  const k = 10 ** digits;
  return Math.round(x * k) / k;
}

/** 0.7696 -> "77.0%" */
export function pct(x: number | null | undefined): string {
  return x === null || x === undefined ? "n/a" : `${(x * 100).toFixed(1)}%`;
}

/** 3120 -> 52 (whole minutes) */
export function minutes(seconds: number): number {
  return Math.round(seconds / 60);
}

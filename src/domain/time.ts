// Local-time helpers built on Intl.DateTimeFormat with a timeZone; no date library.

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export interface LocalParts {
  year: number;
  month: number; // 1..12
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // Mon = 0 .. Sun = 6
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(tz, f);
  }
  return f;
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

/** Weekday of a calendar date, Mon = 0. */
export function weekdayOf(year: number, month: number, day: number): number {
  return (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7;
}

export function localParts(ts: number, tz: string): LocalParts {
  const out: Record<string, number> = {};
  for (const p of formatter(tz).formatToParts(new Date(ts * 1000))) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return {
    year: out.year,
    month: out.month,
    day: out.day,
    hour: out.hour,
    minute: out.minute,
    second: out.second,
    weekday: weekdayOf(out.year, out.month, out.day),
  };
}

/** Seconds the zone is ahead of UTC at `ts`. */
export function utcOffsetS(ts: number, tz: string): number {
  const p = localParts(ts, tz);
  return (
    Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000 - ts
  );
}

/** The instant a wall clock reads y-m-d hh:mm in `tz`. Day/month overflow
 *  normalises (day 32 is the 1st of next month). A time skipped by a clock
 *  change resolves to the instant just after the gap's start; an ambiguous one
 *  to its first occurrence. */
export function zonedToUtc(
  y: number,
  m: number,
  d: number,
  hh: number,
  mm: number,
  tz: string,
): number {
  const naive = Date.UTC(y, m - 1, d, hh, mm) / 1000;
  let t = naive - utcOffsetS(naive, tz);
  t = naive - utcOffsetS(t, tz);
  return t;
}

/** "YYYY-MM-DD" of the local day containing `ts`. */
export function localDate(ts: number, tz: string): string {
  const p = localParts(ts, tz);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

export function parseDate(date: string): {
  year: number;
  month: number;
  day: number;
} {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`bad date: ${date}`);
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

/** Calendar arithmetic on "YYYY-MM-DD", no zone involved. */
export function addDays(date: string, n: number): string {
  const { year, month, day } = parseDate(date);
  const d = new Date(Date.UTC(year, month - 1, day + n));
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function parseClock(hhmm: string): { hour: number; minute: number } {
  const [h, m] = hhmm.split(":").map(Number);
  return { hour: h, minute: m };
}

/** Local midnight (start of the day) of the day containing `ts`. */
export function localMidnight(ts: number, tz: string): number {
  const p = localParts(ts, tz);
  return zonedToUtc(p.year, p.month, p.day, 0, 0, tz);
}

/** `"Wed 16 Dec 06:52"` */
export function formatLocal(ts: number, tz: string): string {
  const p = localParts(ts, tz);
  return `${WEEKDAYS[p.weekday]} ${p.day} ${MONTHS[p.month - 1]} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** `"06:52"` */
export function clockLocal(ts: number, tz: string): string {
  const p = localParts(ts, tz);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** `"Wed 16 Dec"` */
export function dayLocal(ts: number, tz: string): string {
  const p = localParts(ts, tz);
  return `${WEEKDAYS[p.weekday]} ${p.day} ${MONTHS[p.month - 1]}`;
}

/** `"2026-12-16T06:52:00-06:00"` */
export function isoLocal(ts: number, tz: string): string {
  const p = localParts(ts, tz);
  const off = utcOffsetS(ts, tz) / 60;
  const sign = off < 0 ? "-" : "+";
  const abs = Math.abs(off);
  return (
    `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}T` +
    `${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

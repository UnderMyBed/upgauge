import { monthSpan, type MixRow } from "@/lib/chart/aircraftMix";
import { plural } from "@/lib/chart/mixPlotConfig";
import { formatLoadFactor } from "@/lib/format";
import { addSum, ratio } from "@/lib/nullSum";

/** Load factor by month, from the rows the fleet chart draws. Always Σ passengers / Σ seats. */
export interface LfPoint {
  month: string;
  lf: number;
  /** Contiguous calendar months within its own series; a line never crosses two runs. */
  run: number;
  /** A run of one month, which a line cannot show. */
  solo: boolean;
}

export interface LfCounts {
  /** No rows, inside the span. */
  unfiled: number;
  /** Filed, every band quarantined. */
  unknown: number;
  /** Stateable, but the month's seats sum to 0. */
  zeroSeats: number;
  /** Stateable, with at least one quarantined filing left out of its sums, whether or not a clean
   * filing of the same band hides it. Overlaps `zeroSeats`: a month can be both. */
  partial: number;
}

interface LfValue {
  month: string;
  lf: number;
}

export interface LoadFactorSeries {
  /** First and last FILED month. */
  first: string;
  last: string;
  monthly: LfPoint[];
  rolling: LfPoint[];
  latestMonthly: LfValue;
  latestRolling: LfValue | null;
  highest: LfValue;
  lowest: LfValue;
  counts: LfCounts;
}

/** A filed month's sums over its stateable bands; both NULL when it has none. */
interface MonthSum {
  seats: number | null;
  passengers: number | null;
  /** Quarantined filings, which neither sum holds. */
  quarantined: number;
}

function sumByMonth(rows: readonly MixRow[]): Map<string, MonthSum> {
  const byMonth = new Map<string, MonthSum>();
  for (const r of rows) {
    const m = byMonth.get(r.month) ?? { seats: null, passengers: null, quarantined: 0 };
    // Both or neither, so numerator and denominator cover the same filings.
    if (r.seats !== null && r.passengers !== null) {
      m.seats = addSum(m.seats, r.seats);
      m.passengers = addSum(m.passengers, r.passengers);
    }
    m.quarantined += r.quarantinedRows;
    byMonth.set(r.month, m);
  }
  return byMonth;
}

/** `values` is aligned to the calendar span, so adjacency in it is adjacency in time. */
function toPoints(values: (LfValue | null)[]): LfPoint[] {
  const points: LfPoint[] = [];
  let run = 0;
  values.forEach((v, i) => {
    if (!v) return;
    const joins = i > 0 && values[i - 1] !== null;
    if (!joins) run += 1;
    points.push({ ...v, run, solo: !joins && !values[i + 1] });
  });
  return points;
}

/** All 12 calendar months ending at `end` must be stateable: a shorter window covers different
 * seasons. A zero-seat month is stateable and adds nothing to either side. */
function rollingAt(window: (MonthSum | undefined)[]): number | null {
  if (window.length < 12) return null;
  let seats: number | null = null;
  let passengers: number | null = null;
  for (const m of window) {
    if (!m || m.seats === null) return null;
    seats = addSum(seats, m.seats);
    passengers = addSum(passengers, m.passengers);
  }
  return ratio(passengers, seats);
}

/** null when fewer than two months have a load factor. */
export function loadFactorSeries(rows: readonly MixRow[]): LoadFactorSeries | null {
  const byMonth = sumByMonth(rows);
  const filed = [...byMonth.keys()].sort();
  if (filed.length === 0) return null;
  const first = filed[0];
  const last = filed[filed.length - 1];
  const span = monthSpan(first, last);
  const sums = span.map((month) => byMonth.get(month));
  const counts: LfCounts = { unfiled: 0, unknown: 0, zeroSeats: 0, partial: 0 };

  const monthlyValues = span.map((month, i) => {
    const m = sums[i];
    if (!m) counts.unfiled += 1;
    else if (m.seats === null) counts.unknown += 1;
    else {
      if (m.quarantined > 0) counts.partial += 1;
      const lf = ratio(m.passengers, m.seats);
      if (lf !== null) return { month, lf };
      counts.zeroSeats += 1;
    }
    return null;
  });
  const rollingValues = span.map((month, i) => {
    const lf = rollingAt(sums.slice(Math.max(0, i - 11), i + 1));
    return lf === null ? null : { month, lf };
  });

  const monthly = toPoints(monthlyValues);
  if (monthly.length < 2) return null;
  const rolling = toPoints(rollingValues);
  const value = ({ month, lf }: LfPoint): LfValue => ({ month, lf });
  const latestRolling = rolling.at(-1);
  return {
    first,
    last,
    monthly,
    rolling,
    latestMonthly: value(monthly[monthly.length - 1]),
    latestRolling: latestRolling ? value(latestRolling) : null,
    // First month wins a tie.
    highest: value(monthly.reduce((a, b) => (b.lf > a.lf ? b : a))),
    lowest: value(monthly.reduce((a, b) => (b.lf < a.lf ? b : a))),
    counts,
  };
}

/** Why `loadFactorSeries` returned null. */
export function loadFactorAbsence(rows: readonly MixRow[]): string {
  if (rows.length === 0) return "No filings in this window.";
  const stated = [...sumByMonth(rows)].filter(([, m]) => ratio(m.passengers, m.seats) !== null);
  if (stated.length === 0) return "No month in this window has a load factor.";
  return `Only one month has a load factor (${stated[0][0]}), and a line needs at least two.`;
}

export function loadFactorNotes(s: LoadFactorSeries): string[] {
  const { unfiled, unknown, zeroSeats, partial } = s.counts;
  const notes: string[] = [];
  if (unfiled) notes.push(`${plural(unfiled, "month")} with no filings, drawn as gaps.`);
  if (unknown)
    notes.push(`${plural(unknown, "month")} filed but wholly quarantined, drawn as gaps.`);
  if (zeroSeats)
    notes.push(`${plural(zeroSeats, "month")} filed no seats, so there is no load factor.`);
  if (partial)
    notes.push(
      `${plural(partial, "month")} ${partial === 1 ? "leaves" : "leave"} out a quarantined filing.`,
    );
  if (s.rolling.length === 0)
    notes.push(
      unknown === 0 && zeroSeats === 0
        ? "No rolling line: no 12 consecutive months were filed."
        : "No rolling line: no 12 consecutive months can be stated.",
    );
  return notes;
}

const monthAndLf = (v: LfValue) => `${v.month} ${formatLoadFactor(v.lf)}`;

export function loadFactorLabel(s: LoadFactorSeries, title: string): string {
  const parts = [
    `Load factor by month, ${title}, ${s.first} to ${s.last}.`,
    `Latest month ${monthAndLf(s.latestMonthly)}.`,
  ];
  if (s.latestRolling) parts.push(`Latest rolling 12 months ${monthAndLf(s.latestRolling)}.`);
  parts.push(`Highest month ${monthAndLf(s.highest)}, lowest ${monthAndLf(s.lowest)}.`);
  return [...parts, ...loadFactorNotes(s)].join(" ");
}

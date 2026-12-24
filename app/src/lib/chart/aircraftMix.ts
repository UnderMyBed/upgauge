import { runPivot } from "@/lib/db";
import { addSum, numOrNull, ratio } from "@/lib/nullSum";
import { displayValue, resolutionKey } from "@/lib/resolve";
import type { PivotQuery } from "@/lib/pivot/types";

/** One (month, band) cell of the mix, with the band's id already resolved for display.
 *
 * `code` is the raw warehouse id of whatever the stack is broken down by -- a zero-padded BTS
 * AIRCRAFT_TYPE VARCHAR ('079') under the default stack, an AIRLINE_ID under the carrier stack.
 * Never a number (CLAUDE.md: int-parsing '079' breaks the join silently), and never the display
 * form: it is the identity the pivot, and any drill-down permalink, is keyed on. `label` is what
 * a reader sees ('A321nXLR', 'WN'), and the two must not be confused: '612' is the 737-700, not
 * the A321.
 *
 * `departures` is here for one reason: the chart's shade ordering is by gauge
 * (seats / departures), which is a different ordering from band membership (total seats).
 * See toBands, and docs/superpowers/specs/2026-07-31-m4c-aircraft-mix-chart-design.md
 * § Encoding.
 *
 * `passengers` is here for the load-factor chart (loadFactor.ts), which divides it by `seats` on
 * these same rows instead of running a query of its own. The stack itself never reads it. */
export interface MixRow {
  month: string;
  code: string;
  label: string;
  /** NULL, never 0, when every filing behind this (month, band) cell was quarantined. All three
   * measures are `SUM(x) FILTER (WHERE NOT is_quarantined)`, and a SUM over zero passing rows
   * returns NULL -- `sql/02_marts/100_fct_route_month.sql:62` states the rule this file was
   * breaking, in its own comment: "do NOT wrap these in COALESCE(..., 0)".
   *
   * Coercing it here drew the cell as a zero-height band, which on a stacked area reads as "this
   * type flew nothing that month" -- inventing data, the thing this chart's whole gap treatment
   * exists to refuse. Measured over pairs the chart actually draws (>= 2 filed months): 806 such
   * cells across 308 route pairs, 56 cells / 8 carriers, 63 cells / 11 aircraft types. Issue
   * #121. */
  seats: number | null;
  departures: number | null;
  /** Same NULL rule as `seats`. */
  passengers: number | null;
  /** Filings behind this cell that the measures above leave out. A count, so 0 and never NULL,
   * and not implied by the measures: a quarantined filing beside a clean one of the same band
   * leaves them non-NULL and merely lower. */
  quarantinedRows: number;
}

/** WHAT THE STACK IS BROKEN DOWN BY, and everything a reader has to be told about that choice.
 *
 * M4c hard-coded `aircraft_type`. M4d needs a second answer, because `/aircraft/<slug>` is a
 * page that IS one aircraft type: stacking it by type draws a single band whose gauge ordering
 * encodes nothing at all. Stacking by OPERATING CARRIER answers the better question -- who
 * adopted this type, and when -- and, critically, the ramp keeps meaning something, which is
 * measured rather than assumed (see BY_CARRIER).
 *
 * The prose fields are here, next to `key`, and not spread across the component: a dimension
 * and the sentences that describe its ramp are one decision. Splitting them is how a chart ends
 * up stacked by carrier under a title and a legend that both say "aircraft type" -- the failure
 * this whole type exists to make unrepresentable. */
export interface MixDimension {
  /** The pivot dimension key. Also the result column and the resolution key: every dimension in
   * `meta_pivot_dimensions` whose `column_expr` is a single column has all three equal, which
   * both of these are (`route`, the one composite, is not stackable here for that reason). */
  key: string;
  /** In the chart's own title: "Seats by aircraft type". */
  title: string;
  /** One band, singular, for the Other swatch's count: "2 types" / "2 carriers". */
  unit: string;
  /** The empty-frame sentence: "No aircraft-type filings in this window." */
  absent: string;
  /** What the two ends of the ramp MEAN for this stack, and they are not the same claim.
   * Across aircraft types, a darker band is bigger metal. Across carriers of ONE type it is
   * the same metal fitted denser -- over the window this chart draws the A321 spans
   * UA 150.0 seats per departure to F9 230.0 -- so a rail saying "larger metal" on
   * `/aircraft` would be describing an encoding the chart is not drawing. */
  rampLight: string;
  rampDark: string;
  /** The one-line note under the colour key, in the chart's own voice. */
  rampNote: string;
}

/** The M4c stack, and the default: seats by aircraft type. `/route`, `/airport` and `/carrier`
 * all take it, which is why it is a default rather than a required argument -- their three-
 * argument calls mean in M4d exactly what they meant in M4c. */
export const BY_AIRCRAFT_TYPE: MixDimension = {
  key: "aircraft_type",
  title: "aircraft type",
  unit: "type",
  absent: "aircraft-type",
  rampLight: "smaller metal",
  rampDark: "larger metal",
  rampNote: "← lightest is the smallest metal, by seats per departure",
};

/** The `/aircraft` stack: seats by operating carrier.
 *
 * THE RAMP STILL ENCODES SOMETHING, MEASURED -- and every figure below names its WINDOW,
 * because the ranking moves with it. Over the full window 2015-01..2026-09, which is what
 * /aircraft fetches and this chart draws, across every operating carrier that filed the type
 * however few departures it flew: the A321nXLR spans UA 150.0 -> F9 230.0
 * (80.0 seats, 53%, on identical metal), the A320-1/2 spans MX 129.3 -> G4 181.6, and the
 * B737-8 spans AS 159.9 -> XP 187.2.
 * The page's trailing-12 TABLE covers a different span and ranks them differently -- the
 * densest B737-8 operator there is SY 186.0, XP here -- so a gauge figure carrying no window
 * is evidence for nothing. On this page the ramp isolates CONFIGURATION choice from FLEET
 * choice, which `/route` cannot separate.
 *
 * `op_airline_id` and not a mainline rollup: the query keeps `grouping: "operating"` (CLAUDE.md
 * -- the operating carrier is the grain and the truth), because rolling Endeavor into Delta
 * would rewrite who "adopted" a type, which is precisely the question this chart answers. */
export const BY_CARRIER: MixDimension = {
  key: "op_airline_id",
  title: "operating carrier",
  unit: "carrier",
  absent: "carrier",
  rampLight: "less dense cabin",
  rampDark: "denser cabin",
  rampNote: "← lightest is the least dense cabin, by seats per departure",
};

/** High enough that the chart is never silently truncated, and low enough to stay a bound.
 *
 * Measured against the built warehouse over the full 2015-01..2026-04 window: the worst-case
 * route produces 1,908 (month, type) groups, and the most aircraft types any one route
 * carries is 36 over 136 months (a 4,896-row absolute ceiling). JFK-LAX -- the flagship
 * example -- returns 996. 10,000 clears the measured worst case 5x and the structural ceiling
 * 2x. A truncated chart would not look broken, it would look like an airline stopped flying,
 * which is precisely the failure this headroom exists to avoid; aircraftMix.test.ts pins the
 * returned count strictly below this bound rather than trusting the arithmetic.
 *
 * M4d re-measured it for the CARRIER stack rather than assuming the type figure covered it,
 * since the bound is now shared: the worst-case aircraft type produces 1,915 (month, carrier)
 * groups (type 035, the CESSNA 172) and the most carriers any one type carries is 25 (type
 * 416) -- 3,400 absolute. The 737-800 this page's tests use returns 952. Same headroom.
 *
 * EXPORTED because /airport unions THREE of these queries and has to know whether any side came
 * back at the bound: a truncated side can drop a cell the overlap query still returns, and the
 * union's subset invariant then throws -- a 500 the proxy has already marked cacheable for
 * thirty days. See endpoints.ts's fetchAirportMix. */
export const AIRCRAFT_MIX_LIMIT = 10000;

/** The pivot the chart is drawn from. No new SQL and no new catalog entries: the existing
 * segment-grain pivot answers this directly (the spec's § Data).
 *
 * `grain: "segment"` is not a choice under either stack. `aircraft_type` is segment-grain only
 * in meta_pivot_dimensions, and the carrier stack is only ever asked for alongside an
 * aircraft-type FILTER, which is segment-grain for the same reason.
 *
 * `grouping: "operating"` because the operating carrier is the grain and the truth
 * (CLAUDE.md) -- under the type stack rolling Endeavor into Delta would not change a single
 * seat, but it is not the filing this chart describes; under the CARRIER stack it would change
 * the bands themselves, merging a regional's adoption of a type into its mainline's.
 *
 * `sort: null` with `sortDesc: true` is the normalized form of "no explicit sort"
 * (normalizeQuery in lib/pivot/types.ts -- the other combination is unrepresentable in the
 * URL format). Order does not matter to this consumer: toBands re-sorts twice, by two
 * different keys, on purpose.
 *
 * Quarantined rows are already excluded by the measure expressions
 * (`SUM(seats) FILTER (WHERE NOT is_quarantined)`); this layer inherits that and must never
 * re-filter.
 *
 * `dimension` and `limit` are LAST and defaulted, so every M4c call site keeps its meaning
 * untouched. `limit` is an argument for the same reason RouteView's row limit is: nothing in
 * production data reaches 10,000, so a caller's truncation handling would otherwise be
 * unreachable and therefore untestable. */
export function aircraftMixQuery(
  filters: [string, string[]][],
  timeFrom: string,
  timeTo: string,
  dimension: MixDimension = BY_AIRCRAFT_TYPE,
  limit: number = AIRCRAFT_MIX_LIMIT,
): PivotQuery {
  return {
    grain: "segment",
    dimensions: ["year_month", dimension.key],
    measures: ["seats", "departures_performed", "passengers"],
    timeFrom,
    timeTo,
    filters,
    sort: null,
    sortDesc: true,
    limit,
    grouping: "operating",
  };
}

export async function fetchAircraftMix(
  filters: [string, string[]][],
  timeFrom: string,
  timeTo: string,
  dimension: MixDimension = BY_AIRCRAFT_TYPE,
  limit: number = AIRCRAFT_MIX_LIMIT,
): Promise<MixRow[]> {
  const result = await runPivot(aircraftMixQuery(filters, timeFrom, timeTo, dimension, limit));
  return result.rows.map((r) => {
    // `dimension.key` reads BOTH the result column and the resolution key -- see MixDimension.
    // Reading a literal column name here is the hard-coded-dimension regression: the carrier
    // pivot's rows carry no `aircraft_type` column at all, so every row would collapse to the
    // single code "undefined" and the chart would draw one band.
    const code = String(r[dimension.key]);
    return {
      month: String(r.year_month),
      code,
      // displayValue(), not `hit?.code ?? code`: the three-way display contract
      // (absent -> raw id, resolved-without-a-code -> the name, resolved -> the code) lives
      // in exactly one place, and re-deriving it locally is how the two copies drift --
      // lib/resolve.ts's own header records that having happened once already.
      label: displayValue(result.resolved.get(resolutionKey(dimension.key, code)), code),
      // NOT `?? 0` (#121). `numOrNull` tests the absence BEFORE the conversion, since
      // `Number(null)` is 0 and would reinstate the coercion one line later.
      seats: numOrNull(r.seats),
      departures: numOrNull(r.departures_performed),
      passengers: numOrNull(r.passengers),
      quarantinedRows: Number(r.quarantined_rows),
    };
  });
}

/** The six-token monochrome ramp from app/src/app/globals.css, in ramp order. `--g0` is
 * reserved for Other and is not assignable to a type band, which is why it is not in this
 * list -- docs/design/system.md § Charts owns the values. */
export const BAND_TOKENS = ["--g1", "--g2", "--g3", "--g4", "--g5"] as const;
export type BandToken = (typeof BAND_TOKENS)[number];

/** The token the Other bucket always carries: lightest, and outside the gauge ordering
 * entirely -- Other is a mixture of metal sizes, so it has no gauge to be ordered by. */
export const OTHER_TOKEN = "--g0";

export interface SeriesPoint {
  month: string;
  seats: number;
}

/** The month axis a chart of these rows is drawn on, and where it must BREAK.
 *
 * A month in which the subject filed nothing is not zero seats -- it is unknown. T-100 is a
 * filing, so "no row" means "nobody filed", which is not the same claim as "nobody flew" and
 * is certainly not "0 seats flew". Drawing it either way invents data:
 *
 *   - joining the two surrounding samples (what shipped in M4c) draws a straight edge across
 *     the absence, so a reader reads seats for months that filed nothing;
 *   - zero-filling it draws the stack collapsing to the floor and back, which asserts a
 *     shutdown the data does not record.
 *
 * So the area BREAKS. `series` therefore carries a point only for months that filed, and this
 * axis says which contiguous stretch each of those months belongs to; the renderer draws one
 * area per stretch, so an absent month leaves a hole rather than an edge.
 *
 * Measured over the built warehouse: 14,629 of 23,483 route pairs (62%) have at least one
 * interior gap, and HNL-LAS -- 7.07 M seats -- has six consecutive absent months
 * (2020-04..2020-09) INSIDE the COVID band the chart labels "in window on purpose".
 *
 * `solo` exists because a run of one month has no width: it serializes to a degenerate,
 * invisible path, and 9,867 of 23,483 route pairs (42%) have at least one such isolated
 * interior month. Erasing a filing is the same class of dishonesty as inventing one, so the
 * renderer draws those runs stroked instead of filled. */
export interface MonthAxis {
  /** Every month from the first FILED month to the last, contiguous, drawable or not -- which
   * is the window every sentence around the chart names, and since the x domain is pinned to it
   * (`buildMixPlotConfig`) the window the axis draws too. It is deliberately NOT first->last
   * DRAWABLE month: a wholly-quarantined month outside that narrower range is still inside the
   * stated window, and taking the span from the drawable months alone dropped 71 of them across
   * 58 pairs out of their own counts. */
  span: string[];
  /** Months in `span` with no filing at all, in order. NOT filed and NOT quarantined -- nobody
   * filed anything. */
  gaps: string[];
  /** Months in `span` that WERE filed and whose every filing failed an invariant, so no band's
   * height can be stated. They break the runs exactly as `gaps` do -- the geometry of an
   * absence is the same whichever cause it has -- but they are counted separately, because the
   * sentence a reader gets must not name the wrong cause. A chart saying "3 months with no
   * filings" about a month that WAS filed is false in the one line a sighted reader reads.
   *
   * Measured over pairs the chart draws: 359 such months. They carry zero stateable seats by
   * construction, so breaking them erases nothing. */
  unknowable: string[];
  /** Months that ARE drawn -- at least one band's height is stateable -- but that also leave out
   * at least one quarantined filing, so the stack UNDERSTATES them by an amount nobody can state.
   * Counted from filings, not from NULL cells: a quarantined filing beside a clean one of the
   * same band leaves the cell non-NULL and merely lower.
   *
   * These are not broken, and the measurement is why. 702 such months exist over the pairs this
   * chart draws, and they hold 14,704,916 stateable seats between them -- the largest single month
   * (LAS-LAX 2019-03) has 321,837 stateable seats across 12 cells with ONE filing left out.
   * Dropping the month to avoid understating it would erase all of that, and erasing a filing is
   * the same class of dishonesty as inventing one. Nor is the understatement bounded near zero:
   * 151 of the 930 filings left out are `load_factor_gt_1` carrying 112,550 filed seats, not
   * `zero_seats`. So the month is drawn from what CAN be stated and the shortfall is disclosed,
   * which is this project's standing answer to dirt -- surface it, never clamp it. */
  understated: string[];
  /** month -> id of the contiguous run of drawable months it belongs to. Gap and unknowable
   * months are absent. */
  run: Map<string, number>;
  /** Run ids covering exactly one month. */
  solo: Set<number>;
}

/** Every month from `from` to `to` inclusive. Arithmetic on the year/month integers rather
 * than on Date: a Date-based walk is one timezone bug away from skipping or repeating a month
 * (the same reason monthStart() in AircraftMixChart is pinned to UTC). */
export function monthSpan(from: string, to: string): string[] {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  const out: string[] = [];
  for (let i = fy * 12 + (fm - 1); i <= ty * 12 + (tm - 1); i++) {
    out.push(`${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`);
  }
  return out;
}

/** Split the drawable months into contiguous runs, and name the months between them by CAUSE.
 *
 * `filed` is every month with at least one stateable cell -- the months that can be drawn.
 * `unknowable` is every month that was filed and whose every cell is quarantined, and
 * `understated` every drawable month leaving out at least one quarantined filing. Both are
 * filtered to the span here rather than by the caller, so a month outside the drawn window is not
 * counted against a window it is not in -- the same rule the unfiled months have always followed. */
function monthAxis(filed: string[], unknowable: string[], understated: string[]): MonthAxis {
  // No filings at all: an empty axis rather than a crash on filed[0]. The renderer never gets
  // here (it states the absence in words below two months), but toBands is exported and a
  // caller that hands it nothing deserves an answer, not a TypeError.
  if (filed.length === 0) {
    return {
      span: [],
      gaps: [],
      unknowable: [],
      understated: [],
      run: new Map(),
      solo: new Set(),
    };
  }
  // THE SPAN IS THE WINDOW THE READER IS TOLD ABOUT, which is first->last FILED month, not
  // first->last STATEABLE one. Taken over `filed` alone this excluded any wholly-quarantined
  // month lying outside the drawable range but inside the stated one -- 71 months across 58
  // pairs, e.g. /route/ATK-FAI, whose chart said `2015-08 → 2026-05` and `13 months filed but
  // wholly quarantined` while 2026-05 was a fourteenth, undrawn and unmentioned. The filter
  // below is what keeps a month outside the stated window out of its count; it cannot also be
  // what defines the window.
  const bounds = [...filed, ...unknowable].sort();
  const span = monthSpan(bounds[0], bounds[bounds.length - 1]);
  const inSpan = new Set(span);
  const filedSet = new Set(filed);
  const run = new Map<string, number>();
  const size = new Map<number, number>();
  let current = 0;
  let previousFiled = false;
  for (const month of span) {
    if (!filedSet.has(month)) {
      previousFiled = false;
      continue;
    }
    if (!previousFiled) current += 1;
    run.set(month, current);
    size.set(current, (size.get(current) ?? 0) + 1);
    previousFiled = true;
  }
  const unknowableSet = new Set(unknowable);
  return {
    span,
    // THE TWO CAUSES ARE SPLIT HERE, and `gaps` is the narrower of the two now: a month that
    // was filed but is wholly quarantined is NOT "no filings", and folding it in would put a
    // false sentence on the chart. Both still break the runs above.
    gaps: span.filter((m) => !filedSet.has(m) && !unknowableSet.has(m)),
    unknowable: unknowable.filter((m) => inSpan.has(m)),
    understated: understated.filter((m) => inSpan.has(m)),
    run,
    solo: new Set([...size].filter(([, n]) => n === 1).map(([id]) => id)),
  };
}

export interface Band {
  code: string;
  label: string;
  token: BandToken;
  series: SeriesPoint[];
}

export interface OtherSummary {
  /** How many BANDS this bucket aggregates -- aircraft types under the default stack, operating
   * carriers under BY_CARRIER. The name is M4c's and is kept because `toBands` and every caller
   * of it are the only readers; what a band IS comes from the caller's `MixDimension.unit`, which
   * is what the swatch is actually written from ("2 types" / "2 carriers"). Zero means there is
   * no Other band to draw, and `series` is empty rather than a row of zeroes. */
  typeCount: number;
  /** Share of the route's TOTAL seats, not of the remainder. The legend rail states this out
   * loud because Other is often not a rounding error: the top five cover a median 94.5% of
   * seats on routes with more than five types, but 1,655 of 4,744 fall below 90% and the worst is 45.9%
   * (measured -- the spec's § "The Other band is not a rounding error"). */
  seatShare: number | null;
  series: SeriesPoint[];
}

/** Total seats and total departures per aircraft type, plus its label. */
interface TypeTotal {
  code: string;
  label: string;
  /** NULL when every one of this band's cells was quarantined -- the band exists in the window
   * and nothing about its size can be stated. Two aircraft types are in that state on this
   * warehouse (BTS 201 and 489, both filed only by F4 in 2025-08), so `/carrier/F4`'s own mix
   * chart reaches it. */
  seats: number | null;
  departures: number | null;
}

/** Seats per departure over the whole window, or `null` when nothing was flown.
 *
 * `null`, not 0 and not NaN, and the distinction is load-bearing. A type with no performed
 * departures has an UNKNOWN gauge, not a small one -- aircraft type 650 (DC-9-50) appears on
 * JFK-LAX with 0 seats and 0 departures, so the naive `seats / departures` is 0/0 = NaN, and
 * a NaN comparator result makes Array.prototype.sort's order implementation-defined. Treating
 * it as 0 instead would be worse than undefined behaviour: it would make an aircraft that flew
 * nothing the LIGHTEST band on the chart, which is a claim about metal size drawn from no
 * evidence. Unknown sorts last, matching DuckDB's own NULLS LAST default for `ORDER BY ASC`.
 *
 * `ratio` (lib/nullSum.ts) now owns all three refusals -- an unknowable numerator, an unknowable
 * denominator, and a measured zero denominator -- so a band whose every filing was quarantined
 * gets the same "unknown, sorts last" treatment a band that flew nothing already had, rather
 * than `null / null` evaluating to NaN and making the sort order implementation-defined. */
function gauge(t: TypeTotal): number | null {
  return ratio(t.seats, t.departures);
}

/** Ascending, nulls last. */
function byGaugeAscNullsLast(a: TypeTotal, b: TypeTotal): number {
  const ga = gauge(a);
  const gb = gauge(b);
  if (ga === null && gb === null) return a.code.localeCompare(b.code);
  if (ga === null) return 1;
  if (gb === null) return -1;
  // Ties are real (four types at an identical gauge is unlikely; two is not), and an
  // unbroken tie leaves the token assignment at the mercy of input order. `code` is the only
  // stable identity available here -- an arbitrary but deterministic tiebreak, which is the
  // property that matters: the same data must always produce the same chart.
  return ga - gb || a.code.localeCompare(b.code);
}

/** Descending, NULLS LAST, with the same deterministic tiebreak.
 *
 * Written out rather than `(b.seats ?? 0) - (a.seats ?? 0)`: a band that measurably flew nothing
 * and a band whose size is unknowable are different findings, and `?? 0` ties them -- handing the
 * winner to input order, which is the "right answer by accident of row order" failure this
 * project has already paid for. An unknowable band must not win a top-5 membership slot it
 * cannot be shown to deserve. Same shape as `endpoints.ts`'s own `bySeatsDesc`. */
function bySeatsDesc(a: TypeTotal, b: TypeTotal): number {
  if (a.seats === null && b.seats === null) return a.code.localeCompare(b.code);
  if (a.seats === null) return 1;
  if (b.seats === null) return -1;
  return b.seats - a.seats || a.code.localeCompare(b.code);
}

/** Every month holding a quarantined filing, whether or not a clean filing of the same band sits
 * beside it. A NULL cell is not the test: it finds only the bands that lost every filing. */
export function quarantinedMonths(rows: readonly MixRow[]): Set<string> {
  return new Set(rows.filter((r) => r.quarantinedRows > 0).map((r) => r.month));
}

/** Fold the flat (month, type) rows into stacked-area bands.
 *
 * TWO ORDERINGS, and they are not the same one applied twice. This is the single most
 * important detail in M4c (the spec's § Encoding) and the easiest to collapse by accident:
 *
 *   - MEMBERSHIP -- which five types get their own band -- is by TOTAL SEATS, descending.
 *     Everything else is aggregated into Other.
 *   - SHADE -- which of `--g1`..`--g5` a band gets -- is by GAUGE, ascending, so the lightest
 *     band is the smallest metal and an upgauge darkens the stack.
 *
 * On JFK-LAX the A321nXLR is first by seats AND the lightest by gauge, so it alone cannot tell
 * a correct implementation from a single-sort one; positions 2-5 disagree completely (seats:
 * B767-3/R, B767-4, B757-2, A320-1/2 -- gauge: A320-1/2, B757-2, B767-3/R, B767-4). A chart
 * built from one sort looks entirely plausible and encodes nothing.
 *
 * Returned in SHADE order, `--g1` first. That makes the array directly usable as the stack
 * order: light at the bottom, dark on top, so the ramp reads as a gradient rather than as
 * six unrelated greys, which is the whole reason the categories are ordered at all.
 *
 * Every band carries a point for every month THE SUBJECT FILED, zero-filled where that
 * particular type did not fly -- a stacked area needs every series sampled at the same x or
 * the bands misalign. It carries NO point for a month the subject did not file at all: that
 * month is unknown, not zero, and the returned `axis` is what tells the renderer to break the
 * area there instead of drawing across it. See MonthAxis. */
export function toBands(rows: MixRow[]): {
  bands: Band[];
  other: OtherSummary;
  axis: MonthAxis;
} {
  // A MONTH IS DRAWABLE WHEN AT LEAST ONE OF ITS CELLS CAN BE STATED, and that is a different
  // set from "a month with rows" (#121). A stacked area's y is cumulative, so a month with
  // nothing stateable has no height anywhere and must break the runs; a month with SOME
  // stateable cells still has real bands to draw and must not be thrown away over them. The two
  // are counted separately below and disclosed separately, because their causes differ.
  const stateable = new Set<string>();
  const filedAtAll = new Set<string>();
  for (const r of rows) {
    filedAtAll.add(r.month);
    if (r.seats !== null) stateable.add(r.month);
  }
  const months = [...stateable].sort();
  const axis = monthAxis(
    months,
    [...filedAtAll].filter((m) => !stateable.has(m)).sort(),
    [...quarantinedMonths(rows)].filter((m) => stateable.has(m)).sort(),
  );

  // FOLDED WITH SUM SEMANTICS (lib/nullSum.ts), not `+`: `null + 5` is `5`, so a running total
  // on `+` re-coerces every NULL the mapper stopped coercing, and a band whose every cell is
  // unknowable would report a total of 0 -- the lightest gauge and a plausible membership rank,
  // both invented.
  const totals = new Map<string, TypeTotal>();
  for (const r of rows) {
    const t = totals.get(r.code) ?? { code: r.code, label: r.label, seats: null, departures: null };
    t.seats = addSum(t.seats, r.seats);
    t.departures = addSum(t.departures, r.departures);
    totals.set(r.code, t);
  }

  const members = [...totals.values()].sort(bySeatsDesc).slice(0, BAND_TOKENS.length);
  const memberCodes = new Set(members.map((t) => t.code));

  // A SECOND sort, of the same five, on a different key. Not `.reverse()`, not a re-slice of
  // the first sort -- see this function's header.
  const shaded = [...members].sort(byGaugeAscNullsLast);

  // month -> code -> seats, so a band's series is a lookup per month rather than a scan. Folded
  // with `addSum` for the same reason the totals above are, and left `null` where a cell cannot
  // be stated so the series builder below can tell that apart from a band with no row at all.
  const byMonth = new Map<string, Map<string, number | null>>();
  for (const r of rows) {
    const m = byMonth.get(r.month) ?? new Map<string, number | null>();
    m.set(r.code, addSum(m.get(r.code) ?? null, r.seats));
    byMonth.set(r.month, m);
  }

  const bands: Band[] = shaded.map((t, i) => ({
    code: t.code,
    label: t.label,
    token: BAND_TOKENS[i],
    // `months` is the DRAWABLE months, so a wholly-unknowable month contributes no point here
    // and `axis.run` breaks the area at it -- the same hole an unfiled month leaves.
    //
    // Inside a drawable month a `null` cell still resolves to 0, and that is deliberate rather
    // than an oversight: the stack is cumulative, so omitting one component at one x would leave
    // every band above it with an uncomputable y and take the whole month down with it. What
    // that would cost is measured (MonthAxis.understated). The month is drawn from what can be
    // stated and the shortfall is DISCLOSED, on the chart and in its aria-label -- never silently
    // folded into the "no filings" count.
    series: months.map((month) => ({ month, seats: byMonth.get(month)?.get(t.code) ?? 0 })),
  }));

  const otherTypes = [...totals.values()].filter((t) => !memberCodes.has(t.code));
  const totalSeats = [...totals.values()].reduce<number | null>((a, t) => addSum(a, t.seats), null);
  const otherSeats = otherTypes.reduce<number | null>((a, t) => addSum(a, t.seats), null);

  const other: OtherSummary = {
    typeCount: otherTypes.length,
    // Guarded, not because a route with zero seats is expected, but because the alternative
    // is rendering NaN% in the legend rail under a DATA AS OF badge.
    // `null`, never 0, when the share cannot be stated -- and there are TWO ways it cannot.
    // The comment this replaces justified `?? 0` against a zero DENOMINATOR only ("the
    // alternative is rendering NaN%"), and quietly did the same to an unknowable NUMERATOR:
    // where every type in Other is wholly quarantined `otherSeats` is null, `ratio` correctly
    // refuses, and `?? 0` restated the refusal as the measurement `0.0% of seats`. Live on
    // /route/SEA-YAK, ANI-TLT, GAL-HSL and KYU-NUL, in the visible rail AND the aria-label.
    // NO types in Other is a measured 0%: nothing is in the bucket, which is a fact. An
    // unknowable share is the different case -- types ARE in the bucket and their seats cannot
    // be summed -- and only that one gets the em dash.
    seatShare: otherTypes.length === 0 ? 0 : ratio(otherSeats, totalSeats),
    // Empty, not zero-filled, when there is nothing to aggregate: the renderer gates on
    // `typeCount > 0`, and an all-zero series would otherwise put an invisible band and a
    // "0 other types" legend entry on every chart of a five-type route.
    series:
      otherTypes.length === 0
        ? []
        : months.map((month) => {
            const m = byMonth.get(month);
            return {
              month,
              seats: otherTypes.reduce((a, t) => a + (m?.get(t.code) ?? 0), 0),
            };
          }),
  };

  return { bands, other, axis };
}

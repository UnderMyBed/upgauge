import { describe, expect, it } from "vitest";
import { fetchAircraftMix, toBands, type MixRow } from "@/lib/chart/aircraftMix";
import { dataAsOf, runPivot } from "@/lib/db";
import { EARLIEST_MONTH } from "@/lib/entityFacts";
import {
  loadFactorAbsence,
  loadFactorLabel,
  loadFactorNotes,
  loadFactorSeries,
  type LoadFactorSeries,
} from "@/lib/chart/loadFactor";
import { heatmapGrid } from "@/lib/chart/seasonality";

function row(
  month: string,
  seats: number | null,
  passengers: number | null,
  code = "614",
  // A band is NULL only because its filings were quarantined.
  quarantinedRows = seats === null || passengers === null ? 1 : 0,
): MixRow {
  return {
    month,
    code,
    label: code,
    seats,
    departures: seats === null ? null : 1,
    passengers,
    quarantinedRows,
  };
}

/** `n` consecutive calendar months starting at `from`. */
function months(from: string, n: number): string[] {
  const [y, m] = from.split("-").map(Number);
  return Array.from({ length: n }, (_, i) => {
    const k = y * 12 + (m - 1) + i;
    return `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}`;
  });
}

const flat = (list: string[], seats = 100, passengers = 80) =>
  list.map((m) => row(m, seats, passengers));

function series(rows: MixRow[]): LoadFactorSeries {
  const s = loadFactorSeries(rows);
  if (!s) throw new Error("expected a series");
  return s;
}

describe("loadFactorSeries", () => {
  it("states rolling 12 as a ratio of sums, not a mean of ratios", () => {
    const m = months("2020-01", 12);
    const s = series([...flat(m.slice(0, 11), 10_000, 9_000), row(m[11], 10, 1)]);
    expect(s.rolling[0].lf).toBeCloseTo(99001 / 110010, 10);
    expect(s.rolling[0].lf).not.toBeCloseTo((11 * 0.9 + 0.1) / 12, 3);
  });

  it("states no rolling value for any window holding an unfiled month", () => {
    const m = months("2020-01", 30);
    const s = series(flat(m.filter((x) => x !== m[14])));
    // Windows ending at index 11..13 and 26..29 exclude index 14.
    expect(s.rolling.map((p) => p.month)).toEqual([...m.slice(11, 14), ...m.slice(26)]);
    expect(s.counts.unfiled).toBe(1);
  });

  it("needs all 12 months for a rolling value", () => {
    expect(series(flat(months("2020-01", 11))).rolling).toEqual([]);
    expect(series(flat(months("2020-01", 11))).latestRolling).toBeNull();
    const s = series(flat(months("2020-01", 12)));
    expect(s.rolling.map((p) => p.month)).toEqual(["2020-12"]);
  });

  it("breaks the line at a wholly quarantined month", () => {
    const s = series([
      ...flat(["2020-01", "2020-02"]),
      row("2020-03", null, null),
      ...flat(["2020-04", "2020-05"]),
    ]);
    expect(s.monthly.map((p) => p.month)).toEqual(["2020-01", "2020-02", "2020-04", "2020-05"]);
    expect(s.counts.unknown).toBe(1);
    expect(s.counts.unfiled).toBe(0);
    expect(s.monthly[1].run).not.toBe(s.monthly[2].run);
    expect(s.monthly[0].run).toBe(s.monthly[1].run);
  });

  it("breaks the monthly line at a zero-seat month but keeps the rolling window", () => {
    const m = months("2020-01", 13);
    const s = series([...flat(m.filter((x) => x !== m[6])), row(m[6], 0, 0)]);
    expect(s.monthly.map((p) => p.month)).not.toContain(m[6]);
    expect(s.counts.zeroSeats).toBe(1);
    expect(s.counts.unfiled).toBe(0);
    expect(s.counts.unknown).toBe(0);
    expect(s.rolling.map((p) => p.month)).toEqual(m.slice(11));
    expect(s.rolling[0].lf).toBeCloseTo(0.8, 10);
  });

  it("states no rolling value over 12 months that filed no seats", () => {
    const m = months("2020-01", 14);
    const s = series([...flat(m.slice(0, 2)), ...flat(m.slice(2), 0, 0)]);
    expect(s.rolling.map((p) => p.month)).toEqual(m.slice(11, 13));
  });

  it.each([
    ["both NULL", null, null],
    ["seats without passengers", 500, null],
    ["passengers without seats", null, 500],
  ])("leaves out a band with %s and counts the month as partial", (_, seats, passengers) => {
    const s = series([
      row("2020-01", 100, 80, "a"),
      row("2020-01", seats, passengers, "b"),
      row("2020-02", 100, 50),
    ]);
    expect(s.monthly[0]).toMatchObject({ month: "2020-01", lf: 0.8 });
    expect(s.counts.partial).toBe(1);
    expect(s.counts.unknown).toBe(0);
  });

  it("counts a month whose quarantined filing sits beside a clean one in the same band", () => {
    const s = series([row("2020-01", 100, 80, "a", 1), row("2020-02", 100, 50)]);
    expect(s.monthly[0]).toMatchObject({ month: "2020-01", lf: 0.8 });
    expect(s.counts).toEqual({ unfiled: 0, unknown: 0, zeroSeats: 0, partial: 1 });
  });

  it("counts months, not bands or filings", () => {
    const s = series([
      row("2020-01", 100, 80, "a", 1),
      row("2020-01", 100, 80, "b", 3),
      row("2020-02", 100, 50),
    ]);
    expect(s.counts.partial).toBe(1);
  });

  it("does not count a clean month, or a wholly quarantined one, as partial", () => {
    const s = series([...flat(["2020-01", "2020-02"]), row("2020-03", null, null)]);
    expect(s.counts).toEqual({ unfiled: 0, unknown: 1, zeroSeats: 0, partial: 0 });
  });

  it("counts a zero-seat month that left a band out as partial too", () => {
    const s = series([
      ...flat(["2020-01", "2020-02"]),
      row("2020-03", 0, 0, "a"),
      row("2020-03", null, null, "b"),
    ]);
    expect(s.counts).toEqual({ unfiled: 0, unknown: 0, zeroSeats: 1, partial: 1 });
  });

  it("marks an isolated month solo, in each series on its own runs", () => {
    const s = series(flat(["2020-01", "2020-02", "2020-04", "2020-06", "2020-07"]));
    expect(s.monthly.map((p) => p.solo)).toEqual([false, false, true, false, false]);
    const long = series(flat([...months("2020-01", 12), ...months("2021-02", 13)]));
    expect(long.rolling.map((p) => p.solo)).toEqual([true, false, false]);
    expect(long.rolling[0].run).not.toBe(long.rolling[1].run);
    expect(long.rolling[1].run).toBe(long.rolling[2].run);
  });

  it("sums a month's bands before dividing", () => {
    const s = series([
      row("2020-01", 1000, 900, "a"),
      row("2020-01", 10, 1, "b"),
      row("2020-02", 100, 50),
    ]);
    expect(s.monthly.map((p) => p.month)).toEqual(["2020-01", "2020-02"]);
    expect(s.monthly[0].lf).toBeCloseTo(901 / 1010, 10);
  });

  it("does not depend on row order", () => {
    const sorted = months("2020-01", 15).map((m, i) => row(m, 100, 40 + i));
    const shuffled = sorted.map((_, i) => sorted[(i * 7) % 15]);
    expect(series(shuffled)).toEqual(series(sorted));
  });

  it("stops at a dormant subject's last filing", () => {
    const s = series(flat(months("2017-01", 15)));
    expect(s.first).toBe("2017-01");
    expect(s.last).toBe("2018-03");
    expect(s.latestMonthly.month).toBe("2018-03");
    expect(s.latestRolling?.month).toBe("2018-03");
  });

  it("draws a subject that flew empty as 0, not as absent", () => {
    const s = series(flat(months("2020-01", 12), 100, 0));
    expect(s.monthly).toHaveLength(12);
    expect(s.monthly.every((p) => p.lf === 0)).toBe(true);
    expect(s.rolling).toHaveLength(1);
    expect(s.rolling[0].lf).toBe(0);
  });

  it("names the last month with a load factor when the latest is wholly quarantined", () => {
    const s = series([...flat(["2020-01", "2020-02"]), row("2020-03", null, null)]);
    expect(s.last).toBe("2020-03");
    expect(s.latestMonthly).toEqual({ month: "2020-02", lf: 0.8 });
  });

  it("gives a tie for highest and lowest to the first month", () => {
    const s = series([
      row("2020-01", 100, 90),
      row("2020-02", 100, 10),
      row("2020-03", 100, 90),
      row("2020-04", 100, 10),
    ]);
    expect(s.highest).toEqual({ month: "2020-01", lf: 0.9 });
    expect(s.lowest).toEqual({ month: "2020-02", lf: 0.1 });
  });
});

describe("loadFactorSeries over the warehouse", () => {
  it("counts every stateable month of 8V that holds a quarantined filing, on all three charts", async () => {
    // A second grouping of the same filings: by month alone, with no aircraft type to hide in.
    const asOf = await dataAsOf();
    const filters: [string, string[]][] = [["op_airline_id", ["20333"]]];
    const byMonth = await runPivot({
      grain: "segment",
      dimensions: ["year_month"],
      measures: ["seats"],
      timeFrom: EARLIEST_MONTH,
      timeTo: asOf,
      filters,
      sort: null,
      sortDesc: true,
      limit: 1000,
      grouping: "operating",
    });
    const expected = byMonth.rows.filter((r) => r.seats !== null && Number(r.quarantined_rows) > 0);
    // DATASET-PINNED: 92 on the 2026-09 warehouse. A refresh that moves it re-measures it; the
    // comparison below holds on any warehouse.
    expect(expected).toHaveLength(92);
    const rows = await fetchAircraftMix(filters, EARLIEST_MONTH, asOf);
    expect(series(rows).counts.partial).toBe(expected.length);
    expect(toBands(rows).axis.understated).toHaveLength(expected.length);
    expect(heatmapGrid(rows)!.counts.understated).toBe(expected.length);
  });
});

/** `n` each of: unfiled, wholly quarantined, zero-seat and partial months. */
function dirty(n: 1 | 2): MixRow[] {
  const rows = [row("2019-12", 100, 80)];
  const m = months("2020-01", 4 * n + 1);
  for (let i = 0; i < n; i++) {
    // m[4i] is left unfiled
    rows.push(row(m[4 * i + 1], null, null));
    rows.push(row(m[4 * i + 2], 0, 0));
    rows.push(row(m[4 * i + 3], 100, 80, "a"), row(m[4 * i + 3], null, null, "b"));
  }
  rows.push(row(m[4 * n], 100, 80));
  return rows;
}

describe("loadFactorNotes", () => {
  it("states each count, singular", () => {
    expect(loadFactorNotes(series(dirty(1)))).toEqual([
      "1 month with no filings, drawn as gaps.",
      "1 month filed but wholly quarantined, drawn as gaps.",
      "1 month filed no seats, so there is no load factor.",
      "1 month leaves out a quarantined filing.",
      "No rolling line: no 12 consecutive months can be stated.",
    ]);
  });

  it("states each count, plural", () => {
    expect(loadFactorNotes(series(dirty(2)))).toEqual([
      "2 months with no filings, drawn as gaps.",
      "2 months filed but wholly quarantined, drawn as gaps.",
      "2 months filed no seats, so there is no load factor.",
      "2 months leave out a quarantined filing.",
      "No rolling line: no 12 consecutive months can be stated.",
    ]);
  });

  it("says no 12 months were filed when nothing but filing explains it", () => {
    expect(loadFactorNotes(series(flat(["2020-01", "2020-02"])))).toEqual([
      "No rolling line: no 12 consecutive months were filed.",
    ]);
  });

  it.each([
    ["quarantined", row("2020-03", null, null)],
    ["zero-seat", row("2020-03", 0, 0)],
  ])("does not blame filing when a %s month is present", (_, odd) => {
    const s = series([...flat(["2020-01", "2020-02"]), odd]);
    expect(loadFactorNotes(s).at(-1)).toBe(
      "No rolling line: no 12 consecutive months can be stated.",
    );
  });

  it("says nothing about a clean series with a rolling line", () => {
    expect(loadFactorNotes(series(flat(months("2020-01", 12))))).toEqual([]);
  });
});

describe("loadFactorAbsence", () => {
  it("says there are no filings", () => {
    expect(loadFactorSeries([])).toBeNull();
    expect(loadFactorAbsence([])).toBe("No filings in this window.");
  });

  it("says no month has a load factor", () => {
    const rows = [row("2020-01", null, null), row("2020-02", 0, 0)];
    expect(loadFactorSeries(rows)).toBeNull();
    expect(loadFactorAbsence(rows)).toBe("No month in this window has a load factor.");
  });

  it("names the only month with a load factor", () => {
    const rows = [row("2020-01", null, null), row("2020-02", 100, 80)];
    expect(loadFactorSeries(rows)).toBeNull();
    expect(loadFactorAbsence(rows)).toBe(
      "Only one month has a load factor (2020-02), and a line needs at least two.",
    );
  });
});

describe("loadFactorLabel", () => {
  it("states the span, latest, rolling and extremes", () => {
    const m = months("2020-01", 13);
    const rows = m.map((x, i) => row(x, 100, i === 2 ? 95 : i === 4 ? 35 : 80));
    expect(loadFactorLabel(series(rows), "JFK–LAX")).toBe(
      "Load factor by month, JFK–LAX, 2020-01 to 2021-01. Latest month 2021-01 80.00%. " +
        "Latest rolling 12 months 2021-01 77.50%. " +
        "Highest month 2020-03 95.00%, lowest 2020-05 35.00%.",
    );
  });

  it("omits the rolling sentence and appends the notes", () => {
    const rows = [row("2020-01", 100, 90), row("2020-02", 100, 70)];
    expect(loadFactorLabel(series(rows), "VX")).toBe(
      "Load factor by month, VX, 2020-01 to 2020-02. Latest month 2020-02 70.00%. " +
        "Highest month 2020-01 90.00%, lowest 2020-02 70.00%. " +
        "No rolling line: no 12 consecutive months were filed.",
    );
  });
});

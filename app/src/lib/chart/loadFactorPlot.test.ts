// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { MixRow } from "@/lib/chart/aircraftMix";
import { FITS, FIT_VIEW_W, type Fit } from "@/lib/chart/fit";
import { loadFactorSeries } from "@/lib/chart/loadFactor";
import { buildLoadFactorPlotConfig } from "@/lib/chart/loadFactorPlot";
import { renderPlotToSvg } from "@/lib/chart/svg";

const HEIGHT: Record<Fit, number> = { wide: 170, mid: 150, narrow: 170 };

function months(from: string, to: string): string[] {
  const at = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5)) - 1;
  return Array.from({ length: at(to) - at(from) + 1 }, (_, i) => {
    const k = at(from) + i;
    return `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}`;
  });
}

/** One band a month. `lf` null files the month wholly quarantined. */
function rows(list: string[], lf: (month: string, i: number) => number | null): MixRow[] {
  return list.map((month, i) => {
    const v = lf(month, i);
    return {
      month,
      code: "614",
      label: "B737-8",
      seats: v === null ? null : 1000,
      departures: v === null ? null : 6,
      passengers: v === null ? null : Math.round(v * 1000),
      quarantinedRows: v === null ? 1 : 0,
    };
  });
}

const eighties = (_: string, i: number) => 0.8 + (i % 11) / 100;

function draw(data: MixRow[], fit: Fit = "wide"): Element {
  const s = loadFactorSeries(data);
  if (!s) throw new Error("expected a series");
  const host = document.createElement("div");
  host.innerHTML = renderPlotToSvg(buildLoadFactorPlotConfig(s, "HNL–LAS", fit));
  return host.querySelector("svg")!;
}

const MONTHLY = 'g[stroke="var(--ink-3)"][stroke-width="1.1"] path';
const ROLLING = 'g[stroke="var(--ink)"][stroke-width="2.2"] path';
const MONTHLY_DOT = 'g[fill="var(--ink-3)"] circle';
const ROLLING_DOT = 'g[fill="var(--ink)"] circle';
const COVID_RECT = 'g[fill="var(--panel-2)"] rect';

const vertices = (path: Element) =>
  [...path.getAttribute("d")!.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map((m) => ({
    x: Number(m[1]),
    y: Number(m[2]),
  }));

const translate = (el: Element) => {
  const m = /translate\(([-\d.]+),([-\d.]+)\)/.exec(el.getAttribute("transform")!)!;
  return { x: Number(m[1]), y: Number(m[2]) };
};

/** Month to x, read off the chart's own year ticks. */
function xScale(svg: Element): (month: string) => number {
  const ticks = [...svg.querySelectorAll('g[aria-label="x-axis tick label"] text')].map((t) => ({
    t: Date.parse(`${t.textContent}-01-01T00:00:00Z`),
    x: translate(t).x,
  }));
  if (ticks.length < 2) throw new Error("need two year ticks");
  const [a, b] = [ticks[0], ticks[ticks.length - 1]];
  return (m) => a.x + ((Date.parse(`${m}-01T00:00:00Z`) - a.t) * (b.x - a.x)) / (b.t - a.t);
}

const covidLabel = (svg: Element) =>
  [...svg.querySelectorAll("text")].find((t) => t.textContent!.startsWith("COVID"));

describe("buildLoadFactorPlotConfig", () => {
  it.each(FITS)("keeps the full y scale on data that never leaves the eighties, %s", (fit) => {
    const svg = draw(rows(months("2015-01", "2019-12"), eighties), fit);
    const ticks = [...svg.querySelectorAll('g[aria-label="y-axis tick label"] text')];
    expect(ticks.map((t) => t.textContent)).toEqual(["0%", "20%", "40%", "60%", "80%", "100%"]);
    expect(translate(ticks[0]).y).toBeCloseTo(HEIGHT[fit] - 22, 0);
    expect(translate(ticks[5]).y).toBeCloseTo(18, 0);
  });

  it("draws 50% halfway up the frame", () => {
    const svg = draw(rows(["2020-01", "2020-02", "2020-03"], (_, i) => [0.8, 0.5, 0.9][i]));
    const mid = vertices(svg.querySelector(MONTHLY)!)[1];
    expect(mid.y).toBeCloseTo((18 + (170 - 22)) / 2, 1);
  });

  // HNL–LAS filed nothing for 2020-04 to 2020-09.
  it.each(FITS)("draws no line through six unfiled months, %s", (fit) => {
    const filed = months("2015-01", "2026-09").filter((m) => m < "2020-04" || m > "2020-09");
    const svg = draw(rows(filed, eighties), fit);
    const hole = xScale(svg)("2020-06");
    const monthly = [...svg.querySelectorAll(MONTHLY)];
    expect(monthly).toHaveLength(2);
    expect(monthly.flatMap(vertices)).toHaveLength(filed.length);
    const rolling = [...svg.querySelectorAll(ROLLING)];
    expect(rolling).toHaveLength(2);
    for (const path of [...monthly, ...rolling]) {
      const xs = vertices(path).map((v) => v.x);
      expect(Math.min(...xs) < hole && Math.max(...xs) > hole).toBe(false);
    }
  });

  it("draws a solo month as a dot at its own month and load factor", () => {
    const filed = ["2020-01", "2020-02", "2020-06", "2021-01", "2021-02"];
    const svg = draw(rows(filed, (m) => (m === "2020-06" ? 0.25 : 0.8)));
    const dots = [...svg.querySelectorAll(MONTHLY_DOT)];
    expect(dots).toHaveLength(1);
    expect(Number(dots[0].getAttribute("cx"))).toBeCloseTo(xScale(svg)("2020-06"), 0);
    expect(Number(dots[0].getAttribute("cy"))).toBeCloseTo(148 - 0.25 * 130, 1);
    expect(dots[0].getAttribute("r")).toBe("1.6");
    expect(svg.querySelectorAll(MONTHLY)).toHaveLength(2);
  });

  it("draws a solo rolling value as a heavier dot", () => {
    const svg = draw(rows(months("2020-02", "2021-01"), () => 0.75));
    const dots = [...svg.querySelectorAll(ROLLING_DOT)];
    expect(dots).toHaveLength(1);
    expect(Number(dots[0].getAttribute("cx"))).toBeCloseTo(950, 0);
    expect(Number(dots[0].getAttribute("cy"))).toBeCloseTo(148 - 0.75 * 130, 1);
    expect(dots[0].getAttribute("r")).toBe("2.4");
    expect(svg.querySelector(ROLLING)).toBeNull();
  });

  it.each(FITS)("paints band, monthly, rolling, then the COVID label, %s", (fit) => {
    // Every kind of mark at once: 2021-02 is a solo month, 2022-03 a solo rolling value.
    const filed = [
      ...months("2018-01", "2020-12"),
      "2021-02",
      ...months("2021-04", "2022-03"),
    ];
    const svg = draw(rows(filed, eighties), fit);
    const order = [
      svg.querySelector(COVID_RECT),
      svg.querySelector(MONTHLY),
      svg.querySelector(MONTHLY_DOT),
      svg.querySelector(ROLLING),
      svg.querySelector(ROLLING_DOT),
      covidLabel(svg) ?? null,
    ];
    expect(order).not.toContain(null);
    for (let i = 1; i < order.length; i++) {
      const follows = order[i - 1]!.compareDocumentPosition(order[i]!);
      expect(follows & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("clamps the COVID band to the chart's own window", () => {
    const svg = draw(rows(months("2020-09", "2023-12"), eighties));
    const rect = svg.querySelector(COVID_RECT)!;
    const left = Number(rect.getAttribute("x"));
    expect(left).toBeCloseTo(46, 0);
    expect(left + Number(rect.getAttribute("width"))).toBeCloseTo(xScale(svg)("2021-06"), 0);
  });

  it("draws no COVID band or label on a chart that starts after it", () => {
    const svg = draw(rows(months("2022-01", "2024-12"), eighties));
    expect(svg.querySelector(COVID_RECT)).toBeNull();
    expect(covidLabel(svg)).toBeUndefined();
  });

  it("runs the x axis over the filed span, past months with no load factor", () => {
    const span = months("2019-07", "2022-06");
    const svg = draw(rows(span, (m) => (m < "2020-01" || m > "2021-06" ? null : 0.8)));
    const x = xScale(svg);
    expect(x("2019-07")).toBeCloseTo(46, 0);
    expect(x("2022-06")).toBeCloseTo(950, 0);
  });

  it.each(FITS)("draws an all-empty subject as a line on the floor, %s", (fit) => {
    const svg = draw(rows(months("2020-01", "2021-12"), () => 0), fit);
    expect(svg.outerHTML).not.toContain("NaN");
    for (const selector of [MONTHLY, ROLLING]) {
      const ys = vertices(svg.querySelector(selector)!).map((v) => v.y);
      expect(new Set(ys)).toEqual(new Set([HEIGHT[fit] - 22]));
    }
  });

  it.each(FITS)("sizes the %s render for its width band, in the mono face", (fit) => {
    const svg = draw(rows(months("2015-01", "2026-09"), eighties), fit);
    expect(svg.getAttribute("viewBox")).toBe(`0 0 ${FIT_VIEW_W[fit]} ${HEIGHT[fit]}`);
    expect(svg.getAttribute("font-size")).toBe("10");
    expect(svg.getAttribute("style")).toContain("var(--font-mono)");
    const years = [...svg.querySelectorAll('g[aria-label="x-axis tick label"] text')].map((t) =>
      Number(t.textContent),
    );
    expect(years[1] - years[0]).toBe(fit === "narrow" ? 3 : 1);
  });
});

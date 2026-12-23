// @vitest-environment jsdom
import * as Plot from "@observablehq/plot";
import { describe, expect, it } from "vitest";
import { BY_AIRCRAFT_TYPE, monthSpan, type MixRow } from "@/lib/chart/aircraftMix";
import { FITS, FIT_VIEW_W, type Fit } from "@/lib/chart/fit";
import { loadFactorSeries } from "@/lib/chart/loadFactor";
import { buildLoadFactorPlotConfig } from "@/lib/chart/loadFactorPlot";
import {
  buildMixPlotConfig,
  covidBand,
  covidLabel,
  MIX_LAYOUTS,
  prepareMixPlot,
} from "@/lib/chart/mixPlotConfig";
import { renderPlotToSvg } from "@/lib/chart/svg";

const LABEL = "COVID — in window on purpose.";
/** The frame's margins, and IBM Plex Mono's 0.6em advance at the root's 10-unit size. */
const LEFT = 46;
const RIGHT = 10;
const GLYPH = 6;

function rows(first: string, last: string): MixRow[] {
  return monthSpan(first, last).map((month) => ({
    month,
    code: "614",
    label: "B737-8",
    seats: 1000,
    departures: 6,
    passengers: 800,
    quarantinedRows: 0,
  }));
}

const CHARTS: Record<string, (data: MixRow[], fit: Fit) => Plot.PlotOptions> = {
  fleet: (data, fit) =>
    buildMixPlotConfig(prepareMixPlot(data, "A–B", BY_AIRCRAFT_TYPE).plot!.args, MIX_LAYOUTS[fit]),
  "load factor": (data, fit) => buildLoadFactorPlotConfig(loadFactorSeries(data)!, "A–B", fit),
};

/** Each drawn line of the label with its horizontal extent, in viewBox units. */
function lines(options: Plot.PlotOptions): { text: string; left: number; right: number }[] {
  const host = document.createElement("div");
  host.innerHTML = renderPlotToSvg(options);
  const text = [...host.querySelectorAll("text")].find((t) => t.textContent!.startsWith("COVID"))!;
  // The mark's dx lands on its group, so the position is the sum up the tree, less the half unit
  // Plot shifts every text mark by for crisp edges.
  let x = -0.5;
  for (let el: Element | null = text; el; el = el.parentElement)
    x += Number(/translate\(([-\d.]+)/.exec(el.getAttribute("transform") ?? "")?.[1] ?? 0);
  const anchor = text.closest("[text-anchor]")?.getAttribute("text-anchor") ?? "middle";
  const spans = [...text.querySelectorAll("tspan")];
  return (spans.length > 0 ? spans : [text]).map((line) => {
    const width = line.textContent!.length * GLYPH;
    const left = anchor === "start" ? x : anchor === "end" ? x - width : x - width / 2;
    return { text: line.textContent!, left, right: left + width };
  });
}

const CASES = Object.keys(CHARTS).flatMap((chart) => FITS.map((fit) => [chart, fit] as const));

describe.each(CASES)("the COVID label on the %s chart, %s", (chart, fit) => {
  const frameRight = FIT_VIEW_W[fit] - RIGHT;
  const draw = (first: string, last: string) => {
    const drawn = lines(CHARTS[chart](rows(first, last), fit));
    expect(drawn.map((l) => l.text)).toEqual([LABEL]);
    return drawn[0];
  };

  it("sits on the left frame edge when the span starts inside COVID", () => {
    const { left, right } = draw("2021-03", "2026-09");
    expect(left).toBeCloseTo(LEFT, 0);
    expect(left).toBeGreaterThanOrEqual(LEFT);
    expect(right).toBeLessThanOrEqual(frameRight);
  });

  it("sits on the right frame edge when the span ends inside COVID", () => {
    const { left, right } = draw("2015-01", "2020-06");
    expect(right).toBeCloseTo(frameRight, 0);
    expect(right).toBeLessThanOrEqual(frameRight);
    expect(left).toBeGreaterThanOrEqual(LEFT);
  });

  // The label fits centred at the wide fit and not at the narrow one.
  it.each([
    ["2019-01", "2026-09"],
    ["2015-01", "2022-06"],
  ])("stays inside the frame at this fit's own width, %s to %s", (first, last) => {
    const { left, right } = draw(first, last);
    expect(left).toBeGreaterThanOrEqual(LEFT);
    expect(right).toBeLessThanOrEqual(frameRight);
  });

  it("stays centred in the frame when the whole span is inside COVID", () => {
    const { left, right } = draw("2020-05", "2021-02");
    expect((left + right) / 2).toBeCloseTo((LEFT + frameRight) / 2, 0);
    expect(left).toBeGreaterThanOrEqual(LEFT);
    expect(right).toBeLessThanOrEqual(frameRight);
  });

  it("stays centred on the band wherever that fits", () => {
    const { left, right } = draw("2015-01", "2026-09");
    const at = (m: string) => Date.parse(`${m}-01T00:00:00Z`);
    const mid = (at("2020-03") + at("2021-06")) / 2;
    const share = (mid - at("2015-01")) / (at("2026-09") - at("2015-01"));
    expect((left + right) / 2).toBeCloseTo(LEFT + share * (frameRight - LEFT), 0);
  });
});

// Either side of the width at which the centred label stops fitting, each within 0.1 unit of it
// except 2024-02, so an assumed label width that is wrong either way moves one of them.
describe.each(Object.keys(CHARTS))("the COVID label near the fitting threshold, %s chart", (chart) => {
  const frameRight = FIT_VIEW_W.narrow - RIGHT;
  const draw = (first: string, last: string) =>
    lines(CHARTS[chart](rows(first, last), "narrow"))[0];

  it.each([
    ["2015-01", "2024-02"],
    ["2015-01", "2024-01"],
  ])("stays centred where it just fits, %s to %s", (first, last) => {
    const { left, right } = draw(first, last);
    const at = (m: string) => Date.parse(`${m}-01T00:00:00Z`);
    const mid = (at("2020-03") + at("2021-06")) / 2;
    const share = (mid - at(first)) / (at(last) - at(first));
    expect((left + right) / 2).toBeCloseTo(LEFT + share * (frameRight - LEFT), 2);
    expect(right).toBeLessThanOrEqual(frameRight);
  });

  it("sits on the edge where it just overruns", () => {
    expect(draw("2017-08", "2026-08").left).toBeCloseTo(LEFT, 2);
    expect(draw("2015-10", "2023-08").right).toBeCloseTo(frameRight, 2);
  });
});

describe("covidLabel in a frame narrower than the label", () => {
  it.each([
    ["2021-03", "2026-09"],
    ["2015-01", "2020-06"],
    ["2020-05", "2021-02"],
  ])("wraps inside the frame, %s to %s", (first, last) => {
    const width = 176;
    const drawn = lines({
      width,
      marginLeft: LEFT,
      marginRight: RIGHT,
      x: { type: "utc", domain: [new Date(`${first}-01`), new Date(`${last}-01`)] },
      marks: covidLabel(covidBand(first, last), { width, first, last }),
    });
    expect(drawn.length).toBeGreaterThan(1);
    expect(drawn.map((l) => l.text.trim()).join(" ")).toBe(LABEL);
    for (const { left, right } of drawn) {
      expect(left).toBeGreaterThanOrEqual(LEFT);
      expect(right).toBeLessThanOrEqual(width - RIGHT);
    }
  });
});

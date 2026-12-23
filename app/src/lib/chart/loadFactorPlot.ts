import * as Plot from "@observablehq/plot";
import type { Fit } from "@/lib/chart/fit";
import { loadFactorLabel, type LfPoint, type LoadFactorSeries } from "@/lib/chart/loadFactor";
import {
  covidBand,
  covidLabel,
  covidRect,
  MARGIN,
  MIX_LAYOUTS,
  monthStart,
} from "@/lib/chart/mixPlotConfig";

/** The width and year ticks are the fleet chart's, so the two x axes line up on a page. */
const HEIGHT: Record<Fit, number> = { wide: 170, mid: 150, narrow: 170 };

/** One path per contiguous run, so no line crosses a month without a value. A run of one month
 * has no length to stroke and is drawn as a dot. */
function lineMarks(
  points: readonly LfPoint[],
  { stroke, strokeWidth, r }: { stroke: string; strokeWidth: number; r: number },
): Plot.Markish[] {
  const at = { x: (p: LfPoint) => monthStart(p.month), y: "lf" };
  const runs = points.filter((p) => !p.solo);
  const solos = points.filter((p) => p.solo);
  return [
    ...(runs.length === 0 ? [] : [Plot.line(runs, { ...at, z: "run", stroke, strokeWidth })]),
    ...(solos.length === 0 ? [] : [Plot.dot(solos, { ...at, r, fill: stroke })]),
  ];
}

export function buildLoadFactorPlotConfig(
  s: LoadFactorSeries,
  title: string,
  fit: Fit,
): Plot.PlotOptions {
  const layout = MIX_LAYOUTS[fit];
  const covid = covidBand(s.first, s.last);
  return {
    className: "plot",
    width: layout.width,
    height: HEIGHT[fit],
    marginLeft: MARGIN.left,
    marginRight: MARGIN.right,
    marginTop: MARGIN.top,
    marginBottom: MARGIN.bottom,
    // Plot's root style hardcodes a sans face; every numeric here is mono and tabular.
    style: { fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" },
    ariaLabel: loadFactorLabel(s, title),
    // The filed span, not the months that have a load factor: the label and the notes name it.
    x: {
      type: "utc",
      label: null,
      ticks: layout.xTicks,
      tickFormat: "%Y",
      domain: [monthStart(s.first), monthStart(s.last)],
    },
    // Fixed, so two subjects compare by eye.
    y: { label: null, grid: true, domain: [0, 1], ticks: 5, tickFormat: ".0%" },
    // Paint order is array order.
    marks: [
      ...covidRect(covid),
      ...lineMarks(s.monthly, { stroke: "var(--ink-3)", strokeWidth: 1.1, r: 1.6 }),
      ...lineMarks(s.rolling, { stroke: "var(--ink)", strokeWidth: 2.2, r: 2.4 }),
      ...covidLabel(covid, { width: layout.width, first: s.first, last: s.last }),
    ],
  };
}

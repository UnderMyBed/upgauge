import { ChartFit } from "@/components/ChartFit";
import type { MixRow } from "@/lib/chart/aircraftMix";
import type { Fit } from "@/lib/chart/fit";
import { loadFactorAbsence, loadFactorNotes, loadFactorSeries } from "@/lib/chart/loadFactor";
import { buildLoadFactorPlotConfig } from "@/lib/chart/loadFactorPlot";
import { renderPlotToSvg, withImgRole } from "@/lib/chart/svg";
import { formatLoadFactor } from "@/lib/format";

/** Monthly and rolling-12 load factor, from the same rows the aircraft-mix chart stacks.
 *
 * Synchronous for the same reason as `AircraftMixChart`: an async child cannot be used as plain
 * JSX under the renderer the page tests use.
 *
 * Every visible string is ONE template literal: React's SSR puts `<!-- -->` between adjacent text
 * nodes, which a raw-bytes needle in app/smoke.sh cannot see through. */

const TRUNCATED =
  "The load factors cannot be stated: the fetch behind this chart hit its row limit.";

export function LoadFactorChart({
  rows,
  title,
  truncated,
}: {
  rows: MixRow[];
  title: string;
  truncated: boolean;
}) {
  // First: every figure below, and every reason for having none, assumes the rows are complete.
  if (truncated) {
    return (
      <Frame title={title}>
        <p className="foot">{TRUNCATED}</p>
      </Frame>
    );
  }

  const series = loadFactorSeries(rows);
  if (series === null) {
    return (
      <Frame title={title}>
        <p className="foot">{loadFactorAbsence(rows)}</p>
      </Frame>
    );
  }

  const { first, last, latestMonthly, latestRolling } = series;
  // Plot's own serialization of warehouse data; it escapes every string it writes.
  const svgFor = (fit: Fit) =>
    withImgRole(renderPlotToSvg(buildLoadFactorPlotConfig(series, title, fit)));
  return (
    // A short span can fall between year ticks, leaving the axis undated, so the window is stated.
    <Frame title={`${title} · ${first} → ${last}`}>
      <ChartFit render={(fit) => <div dangerouslySetInnerHTML={{ __html: svgFor(fit) }} />} />
      <div className="ckey">
        <span>
          <i className="lf-monthly" aria-hidden="true" />
          {`Month · ${latestMonthly.month} ${formatLoadFactor(latestMonthly.lf)}`}
        </span>
        {latestRolling === null ? null : (
          <span>
            <i className="lf-rolling" aria-hidden="true" />
            {`Rolling 12 months · ${latestRolling.month} ${formatLoadFactor(latestRolling.lf)}`}
          </span>
        )}
        {loadFactorNotes(series).map((n) => (
          <span key={n} className="gnum">
            {n}
          </span>
        ))}
      </div>
    </Frame>
  );
}

function Frame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="chart loadfactor">
      <div className="chead">
        <div className="ctitle">
          <span className="deriv">Load factor</span>
        </div>
        <div className="csub">{`${title} · passengers ÷ seats · computed`}</div>
      </div>
      {children}
    </div>
  );
}

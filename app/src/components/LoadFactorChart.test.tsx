// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { LoadFactorChart } from "@/components/LoadFactorChart";
import type { MixRow } from "@/lib/chart/aircraftMix";
import { FITS, FIT_VIEW_W } from "@/lib/chart/fit";

function year(y: number, from = 1, to = 12): string[] {
  return Array.from({ length: to - from + 1 }, (_, i) => `${y}-${String(from + i).padStart(2, "0")}`);
}

function rows(list: string[], passengers: (month: string) => number = () => 800): MixRow[] {
  return list.map((month) => ({
    month,
    code: "614",
    label: "B737-8",
    seats: 1000,
    departures: 6,
    passengers: passengers(month),
    quarantinedRows: 0,
  }));
}

const FULL = rows([...year(2019), ...year(2020)], (m) => (m === "2020-12" ? 500 : 800));

function chart(data: MixRow[], truncated = false) {
  return render(<LoadFactorChart rows={data} title="JFK–LAX" truncated={truncated} />).container;
}

const keyOf = (c: HTMLElement) =>
  [...c.querySelectorAll(".ckey > span")].map((s) => s.textContent);

describe("LoadFactorChart", () => {
  it("names the measure, the subject, the drawn window and that it is computed", () => {
    const c = chart(FULL);
    expect(c.querySelector(".chart.loadfactor .ctitle")!.textContent).toBe("Load factor");
    expect(c.querySelector(".ctitle .deriv")!.textContent).toBe("Load factor");
    expect(c.querySelector(".csub")!.textContent).toBe(
      "JFK–LAX · 2019-01 → 2020-12 · passengers ÷ seats · computed",
    );
  });

  it("names the filed span, not the months that have a load factor", () => {
    const c = chart([
      ...rows(["2020-03", "2020-04"]),
      { ...rows(["2020-06"])[0], seats: null, departures: null, passengers: null, quarantinedRows: 1 },
    ]);
    expect(c.querySelector(".csub")!.textContent).toContain(" · 2020-03 → 2020-06 · ");
  });

  it("draws one labelled image per fit", () => {
    const c = chart(FULL);
    expect(c.querySelectorAll("svg")).toHaveLength(3);
    for (const fit of FITS) {
      const svgs = c.querySelectorAll(`.chart-fit > .fit-${fit} svg[role="img"]`);
      expect(svgs).toHaveLength(1);
      expect(svgs[0].getAttribute("viewBox")!.split(" ")[2]).toBe(String(FIT_VIEW_W[fit]));
      expect(svgs[0].getAttribute("font-size")).toBe("10");
      expect(svgs[0].getAttribute("aria-label")).toBe(
        "Load factor by month, JFK–LAX, 2019-01 to 2020-12. Latest month 2020-12 50.00%. " +
          "Latest rolling 12 months 2020-12 77.50%. " +
          "Highest month 2019-01 80.00%, lowest 2020-12 50.00%.",
      );
    }
  });

  it("keys each line to its latest value, once, outside the renders", () => {
    const c = chart(FULL);
    expect(c.querySelectorAll(".ckey")).toHaveLength(1);
    expect(c.querySelector(".chart-fit .ckey")).toBeNull();
    expect(keyOf(c)).toEqual(["Month · 2020-12 50.00%", "Rolling 12 months · 2020-12 77.50%"]);
    const samples = [...c.querySelectorAll('.ckey > span > i[aria-hidden="true"]')];
    expect(samples.map((i) => i.className)).toEqual(["lf-monthly", "lf-rolling"]);
  });

  it("explains a missing rolling line on a subject that flies one season a year", () => {
    const c = chart(rows([2022, 2023, 2024].flatMap((y) => year(y, 5, 9))));
    expect(c.querySelectorAll('.fit-wide g[stroke-width="1.1"] path')).toHaveLength(3);
    expect(c.querySelector('[stroke-width="2.2"]')).toBeNull();
    expect(c.querySelector(".lf-rolling")).toBeNull();
    expect(keyOf(c)).toEqual([
      "Month · 2024-09 80.00%",
      "14 months with no filings, drawn as gaps.",
      "No rolling line: no 12 consecutive months were filed.",
    ]);
    const notes = [...c.querySelectorAll(".ckey > .gnum")].map((n) => n.textContent);
    expect(notes).toEqual(keyOf(c).slice(1));
  });

  it.each([
    ["with rows", FULL],
    ["with none", []],
  ])("states no figure when the fetch was truncated, %s", (_, data) => {
    const c = chart(data, true);
    expect(c.querySelector("svg")).toBeNull();
    expect(c.querySelector(".ckey")).toBeNull();
    expect(c.querySelector("p.foot")!.textContent).toBe(
      "The load factors cannot be stated: the fetch behind this chart hit its row limit.",
    );
    expect(c.querySelector(".csub")!.textContent).toBe("JFK–LAX · passengers ÷ seats · computed");
  });

  it("says why instead of drawing a one-month subject", () => {
    const c = chart(rows(["2020-05"]));
    expect(c.querySelector("svg")).toBeNull();
    expect(c.querySelector(".ckey")).toBeNull();
    expect(c.querySelector("p.foot")!.textContent).toBe(
      "Only one month has a load factor (2020-05), and a line needs at least two.",
    );
    expect(c.querySelector(".csub")!.textContent).toBe("JFK–LAX · passengers ÷ seats · computed");
  });

  // React separates adjacent text nodes with `<!-- -->`, which a served-bytes needle cannot match.
  it("serves every sentence as one text node", () => {
    const html = [FULL, rows(["2020-05"]), rows(year(2020, 1, 3))]
      .map((r) => renderToString(<LoadFactorChart rows={r} title="JFK–LAX" truncated={false} />))
      .join("");
    expect(html).toContain(">JFK–LAX · 2019-01 → 2020-12 · passengers ÷ seats · computed<");
    expect(html).toContain("</i>Month · 2020-12 50.00%<");
    expect(html).toContain("</i>Rolling 12 months · 2020-12 77.50%<");
    expect(html).toContain(">Only one month has a load factor (2020-05), and a line needs at least two.<");
    expect(html).toContain(">No rolling line: no 12 consecutive months were filed.<");
  });
});

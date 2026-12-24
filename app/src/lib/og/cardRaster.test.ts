import { describe, expect, it } from "vitest";
import type { MixRow } from "@/lib/chart/aircraftMix";
import { renderEntityCard } from "./card";
import { cardChart } from "./entityCard";
import { readCard, yearsIn, type ReadCard } from "./readCard.fixture";

/** The chart's text and hairlines, read off the rasterized PNG. The SVG string cannot stand in
 * for it: it held every label while the image drew none. */

function monthsBetween(first: string, last: string): string[] {
  const out: string[] = [];
  let [y, m] = first.split("-").map(Number);
  for (;;) {
    const month = `${y}-${String(m).padStart(2, "0")}`;
    out.push(month);
    if (month === last) return out;
    if (++m > 12) { m = 1; y++; }
  }
}

/** Two types; A321 overtakes B737-8 in 2023. The stack is 4,000 seats at its highest, so the y
 * ticks are 0k to 4k, and 400 from `lowFrom` on, which leaves gridlines over bare panel. COVID
 * months stop at 3,600, so the band always shows above them for `readCard` to find. */
function rows(first: string, last: string, lowFrom = "2020-03"): MixRow[] {
  return monthsBetween(first, last).flatMap((month) => {
    const covid = month >= "2020-03" && month <= "2021-06";
    const total = month >= lowFrom ? 400 : covid ? 3600 : 4000;
    const a321 = month >= "2023-01" ? 0.75 : 0.25;
    const cell = (code: string, label: string, seats: number, departures: number): MixRow =>
      ({ month, code, label, seats, departures, passengers: 1, quarantinedRows: 0 });
    return [
      cell("614", "B737-8", total * (1 - a321), total * (1 - a321) / 160),
      cell("694", "A321", total * a321, total * a321 / 190),
    ];
  });
}

async function card(mix: MixRow[]): Promise<ReadCard> {
  const { svg, note, gaps, unknowable, understated } = cardChart(mix, "JFK–LAX");
  expect(svg).not.toBeNull();
  return readCard(
    renderEntityCard({
      title: "JFK–LAX",
      subtitle: "A descriptor",
      stats: [{ label: "Seats", value: "1" }],
      chartSvg: svg,
      chartNote: note,
      gaps,
      unknowable,
      understated,
      asOf: "2026-05",
    }),
  );
}

const COVID = "COVID — in window on purpose.";
const COVID_DECOYS = [COVID, "COVID — xx xxxxxx xx xxxxxxx.", "XXXXX — in window on purpose."];

describe("a rasterized card's chart", () => {
  it("draws every year on the x axis", async () => {
    const c = await card(rows("2015-01", "2026-05"));
    expect(await c.years("2015-01", "2026-05")).toEqual(yearsIn("2015-01", "2026-05"));
  });

  it("draws the seat scale: tick labels against their ticks, and the axis name", async () => {
    const c = await card(rows("2015-01", "2026-05"));
    const names = ["0k", "1k", "2k", "3k", "4k"];
    const read = [];
    for (const i of names.keys()) {
      const y = 208 - (190 * i) / 4;
      read.push(await c.read({ x0: 20, x1: 39.5, y0: y - 8, y1: y + 8 }, names));
    }
    expect(read).toEqual(names);
    // The arrow is a glyph the card's subset has to carry; a face without it draws a box.
    expect(await c.read({ x0: 0, x1: 48, y0: -2, y1: 15 }, ["↑ Seats", "  Seats"])).toBe("↑ Seats");
  });

  it("names the COVID band, centred on it", async () => {
    const c = await card(rows("2015-01", "2026-05"));
    // 2020-03 to 2021-06 has its midpoint at x = 508 on this axis; the label is 174 wide.
    expect(await c.read({ x0: 416, x1: 600, y0: 190, y1: 208 }, COVID_DECOYS)).toBe(COVID);
  });

  it("keeps the COVID label and its halo over a full stack", async () => {
    const c = await card(rows("2015-01", "2026-05", "2022-01"));
    expect(await c.read({ x0: 416, x1: 600, y0: 190, y1: 208 }, COVID_DECOYS)).toBe(COVID);
    // Only the halo is panel-light (241) here: the band behind the label is --g1, 208.
    expect(c.lightestIn({ x0: 425, x1: 590, y0: 194, y1: 205 })).toBeGreaterThan(235);
    expect(c.lightestIn({ x0: 200, x1: 365, y0: 194, y1: 205 })).toBeLessThan(215);
  });

  it("draws the crossover note beside its rule", async () => {
    const c = await card(rows("2015-01", "2026-05"));
    const note = "A321 overtakes B737-8 · 2023";
    // Past the midpoint, so the note ends just left of 2023-01, at x = 684.
    expect(
      await c.read({ x0: 505, x1: 682, y0: 14, y1: 34 }, [
        note,
        "B737-8 overtakes A321 · 2023",
        "A321 overtakes B737-8 · 2022",
      ]),
    ).toBe(note);
  });

  it("draws gridlines faint and ticks in ink", async () => {
    const c = await card(rows("2015-01", "2026-05"));
    // The 2k gridline, in 2024 where the stack is low: 10% ink over the panel, not solid.
    const grid = c.darkestAt(800, 110, 116);
    expect(grid).toBeGreaterThan(205);
    expect(grid).toBeLessThan(232);
    // The y tick at 2k, outside the frame. `currentColor` with nothing to inherit is black (0).
    const tick = c.darkestAt(43, 110, 116);
    expect(tick).toBeGreaterThan(20);
    expect(tick).toBeLessThan(120);
  });

  // A window that starts or ends inside COVID puts the band against a side of the frame, and the
  // label sits against that side instead of on the band's centre.
  it("draws the COVID label at the left edge when the window starts inside COVID", async () => {
    const c = await card(rows("2020-09", "2026-05", "2022-01"));
    expect(await c.read({ x0: 44, x1: 226, y0: 190, y1: 208 }, COVID_DECOYS)).toBe(COVID);
    expect(await c.years("2020-09", "2026-05")).toEqual(yearsIn("2020-09", "2026-05"));
  });

  it("draws the COVID label at the right edge when the window ends inside COVID", async () => {
    const c = await card(rows("2015-01", "2020-09"));
    expect(await c.read({ x0: 770, x1: 952, y0: 190, y1: 208 }, COVID_DECOYS)).toBe(COVID);
    expect(await c.years("2015-01", "2020-09")).toEqual(yearsIn("2015-01", "2020-09"));
  });
});

import { ImageResponse } from "next/og";
import { PNG } from "pngjs";
import { createElement } from "react";
import { MARGIN, MIX_LAYOUTS, monthStart } from "@/lib/chart/mixPlotConfig";
import { loadCardFonts } from "./fonts";
import { CARD_SIZE } from "./card";
import { OG_PALETTE } from "./palette";

/** Reads a card back off its own PNG, for tests only.
 *
 * The SVG handed to the rasterizer can hold every label while the image holds none, so a test of
 * a card's chart text has to look at pixels. `read` names which of several candidate strings a
 * region of the card shows, by correlating it with SATORI's drawing of each candidate: the same
 * face through a different outliner, so the chart's own outlining cannot vouch for itself. */

/** The chart's units to card pixels: `card.tsx` draws the 960-unit render 1,112px wide. */
const SCALE = 1112 / MIX_LAYOUTS.wide.width;
const CHART_LEFT = (CARD_SIZE.width - 1112) / 2;
const CHART_FONT_UNITS = 10;

/** Below this a region holds nothing that resembles any candidate. A right answer scores
 * above 0.85; a region with no text in it scores below 0.2. */
const MIN_SCORE = 0.7;

interface Gray {
  width: number;
  height: number;
  at(x: number, y: number): number;
}

/** A region in the chart's own units, origin at the chart's top-left corner. */
export interface UnitBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

async function decode(res: Response): Promise<PNG> {
  return PNG.sync.read(Buffer.from(await res.arrayBuffer()));
}

function hex(png: PNG, x: number, y: number): string {
  const i = (y * png.width + x) * 4;
  return `#${png.data.subarray(i, i + 3).toString("hex").toUpperCase()}`;
}

function gray(png: PNG): Gray {
  return {
    width: png.width,
    height: png.height,
    at: (x, y) => {
      const i = (y * png.width + x) * 4;
      return (png.data[i] + png.data[i + 1] + png.data[i + 2]) / 3;
    },
  };
}

/** One candidate drawn at every quarter-pixel offset: at 11.6px a glyph's antialiasing changes
 * enough with its sub-pixel position to mistake a 5 for a 6. */
const templates = new Map<string, Promise<Gray[]>>();
function templatesFor(text: string): Promise<Gray[]> {
  let made = templates.get(text);
  if (made === undefined) {
    const width = Math.ceil(text.length * 0.6 * CHART_FONT_UNITS * SCALE) + 3;
    const offsets = [0, 0.25, 0.5, 0.75];
    made = Promise.all(
      offsets.flatMap((dx) =>
        offsets.map(async (dy) =>
          gray(
            await decode(
              new ImageResponse(
                createElement(
                  "div",
                  { style: { display: "flex", width, height: 15, background: "#FFFFFF" } },
                  createElement(
                    "div",
                    {
                      style: {
                        display: "flex",
                        position: "absolute",
                        left: 1,
                        top: 0,
                        whiteSpace: "pre",
                        lineHeight: 1,
                        transform: `translate(${dx}px, ${dy}px)`,
                        fontFamily: "IBM Plex Mono",
                        fontSize: CHART_FONT_UNITS * SCALE,
                        color: "#000000",
                      },
                    },
                    text,
                  ),
                ),
                { width, height: 15, fonts: loadCardFonts() },
              ),
            ),
          ),
        ),
      ),
    );
    templates.set(text, made);
  }
  return made;
}

/** The best normalized correlation of `t` against any position inside the region. */
function score(card: Gray, box: UnitBox, t: Gray): number {
  const n = t.width * t.height;
  let best = 0;
  for (let oy = Math.floor(box.y0); oy + t.height <= Math.ceil(box.y1); oy++) {
    for (let ox = Math.floor(box.x0); ox + t.width <= Math.ceil(box.x1); ox++) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      for (let y = 0; y < t.height; y++) {
        for (let x = 0; x < t.width; x++) {
          const a = card.at(ox + x, oy + y);
          const b = t.at(x, y);
          sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
        }
      }
      const d = Math.sqrt((saa - (sa * sa) / n) * (sbb - (sb * sb) / n));
      if (d > 0) best = Math.max(best, (sab - (sa * sb) / n) / d);
    }
  }
  return best;
}

export interface ReadCard {
  /** Which candidate the region shows, or null when it shows none of them. */
  read(box: UnitBox, candidates: string[]): Promise<string | null>;
  /** The lightest gray in a region. */
  lightestIn(box: UnitBox): number;
  /** The darkest gray on a vertical segment: what a horizontal hairline crossing it painted,
   * wherever its antialiasing landed. */
  darkestAt(x: number, y0: number, y1: number): number;
  /** The year labels along the x axis, read at each January inside the window. */
  years(first: string, last: string): Promise<(string | null)[]>;
}

export async function readCard(res: Response): Promise<ReadCard> {
  const png = await decode(res);
  const card = gray(png);
  const top = chartTop(png);
  const px = (x: number) => CHART_LEFT + x * SCALE;
  const py = (y: number) => top + y * SCALE;

  async function read(box: UnitBox, candidates: string[]): Promise<string | null> {
    const at = { x0: px(box.x0), x1: px(box.x1), y0: py(box.y0), y1: py(box.y1) };
    let best: { text: string | null; score: number } = { text: null, score: MIN_SCORE };
    for (const text of candidates) {
      for (const t of await templatesFor(text)) {
        const s = score(card, at, t);
        if (s > best.score) best = { text, score: s };
      }
    }
    return best.text;
  }

  return {
    read,
    lightestIn: (box) => {
      let max = 0;
      for (let y = Math.ceil(py(box.y0)); y <= py(box.y1); y++) {
        for (let x = Math.ceil(px(box.x0)); x <= px(box.x1); x++) max = Math.max(max, card.at(x, y));
      }
      return max;
    },
    darkestAt: (x, y0, y1) => {
      let min = 255;
      for (let y = Math.floor(py(y0)); y <= py(y1); y++) min = Math.min(min, card.at(Math.round(px(x)), y));
      return min;
    },
    years: async (first, last) => {
      const names = yearsIn(first, last);
      const from = monthStart(first).getTime();
      const span = monthStart(last).getTime() - from;
      const frame = MIX_LAYOUTS.wide.width - MARGIN.left - MARGIN.right;
      const axis = MIX_LAYOUTS.wide.height - MARGIN.bottom;
      const out: (string | null)[] = [];
      for (const year of names) {
        const x = MARGIN.left + ((monthStart(`${year}-01`).getTime() - from) / span) * frame;
        // From just under the tick to the foot of the chart.
        out.push(
          await read({ x0: x - 15, x1: x + 15, y0: axis + 6.5, y1: axis + 21 }, names),
        );
      }
      return out;
    },
  };
}

/** Every year whose January falls inside the window -- the x axis's one-year ticks. */
export function yearsIn(first: string, last: string): string[] {
  const out: string[] = [];
  for (let y = Number(first.slice(0, 4)); `${y}-01` <= last; y++) {
    if (`${y}-01` >= first) out.push(String(y));
  }
  return out;
}

/** Where the chart sits is flex layout's answer, so it is read off the image: the COVID band's
 * top edge is the top of the plot frame. Throws on a card with no COVID band to find. */
function chartTop(png: PNG): number {
  for (let y = 300; y < png.height; y++) {
    let run = 0;
    for (let x = 0; x < png.width; x++) {
      run = hex(png, x, y) === OG_PALETTE["panel-2"] ? run + 1 : 0;
      if (run >= 20) return y - MARGIN.top * SCALE;
    }
  }
  throw new Error("readCard: no COVID band on this card, so the chart cannot be located");
}

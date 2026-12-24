import { JSDOM } from "jsdom";
import { parse, type Font, type PathCommand } from "opentype.js";
import { loadCardFonts } from "./fonts";
import { OG_PALETTE } from "./palette";

/** Rewrites a chart SVG into the subset `next/og`'s rasterizer draws the way a browser does.
 *
 * `next/og` builds its resvg with no fonts and offers no option to pass any. The card's own text
 * survives because Satori outlines it first; the chart arrives as an embedded image Satori never
 * looks inside, so every `<text>` in it is dropped without an error. Three rewrites:
 *
 * - each `<text>` becomes a `<path>` of the same glyphs in the card's mono face;
 * - an opacity set on a group moves onto the marks in it, because this resvg honours
 *   `stroke-opacity` and `fill-opacity` on an element and ignores them when inherited. Plot sets
 *   its 10% gridlines on their group, so they came out solid;
 * - the root gets the `color` that `currentColor` takes from `body` on the page. */
export function rasterizableSvg(svg: string): string {
  const root = JSDOM.fragment(svg).firstElementChild;
  if (root === null) throw new Error("rasterizableSvg: not an SVG");

  root.setAttribute("color", OG_PALETTE.ink);
  for (const text of root.querySelectorAll("text")) outline(text);
  for (const mark of root.querySelectorAll("path, line, rect, circle")) {
    for (const name of ["stroke-opacity", "fill-opacity"]) {
      const value = inherited(mark, name);
      if (value !== null) mark.setAttribute(name, value);
    }
  }
  return root.outerHTML;
}

let mono: Font | undefined;

/** Parsed once: a pure function of bytes baked into the build. */
function monoFace(): Font {
  if (mono === undefined) {
    const face = loadCardFonts().find((f) => f.name === "IBM Plex Mono");
    if (face === undefined) throw new Error("rasterizableSvg: no mono face");
    mono = parse(face.data);
  }
  return mono;
}

/** Replaces one `<text>` with its outline. Everything but the text layout attributes is carried
 * over, so fill, halo and transform apply to the path as they did to the text. */
function outline(text: Element): void {
  // Plot wraps a label into <tspan> lines only at a `lineWidth`, which the card's layout never
  // sets. Flattening one onto a single line would misplace it, so refuse instead.
  if (text.childElementCount > 0) throw new Error("rasterizableSvg: multi-line text");

  const content = text.textContent ?? "";
  const size = Number(inherited(text, "font-size"));
  if (!(size > 0)) throw new Error("rasterizableSvg: text with no font-size");
  const font = monoFace();
  // No kerning or ligatures: one advance per character is what makes the face tabular.
  const options = { kerning: false, features: {} };
  const width = font.getAdvanceWidth(content, size, options);
  const anchor = inherited(text, "text-anchor") ?? "start";
  const shift = anchor === "middle" ? width / 2 : anchor === "end" ? width : 0;
  const x = length(text, "x", size) + length(text, "dx", size) - shift;
  const y = length(text, "y", size) + length(text, "dy", size);

  const path = text.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "path");
  for (const { name, value } of text.attributes) {
    if (!["x", "y", "dx", "dy"].includes(name)) path.setAttribute(name, value);
  }
  path.setAttribute("d", pathData(font.getPath(content, x, y, size, options).commands));
  text.replaceWith(path);
}

/** Not opentype.js's own `toPathData`: it decides on a separator from the sign BEFORE rounding, so
 * a coordinate of -8.9e-16 is glued to its neighbour (`12.41 0` becomes `12.410`) and the
 * rasterizer abandons the path there. Every "2" on the axis has such a point. */
function pathData(commands: PathCommand[]): string {
  const at = (...values: number[]) => values.map((v) => v.toFixed(2)).join(" ");
  return commands
    .map((c) => {
      switch (c.type) {
        case "M":
        case "L":
          return c.type + at(c.x, c.y);
        case "Q":
          return c.type + at(c.x1, c.y1, c.x, c.y);
        case "C":
          return c.type + at(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
        case "Z":
          return c.type;
      }
    })
    .join("");
}

function inherited(el: Element, name: string): string | null {
  return el.closest(`[${name}]`)?.getAttribute(name) ?? null;
}

/** A text coordinate in user units. Plot writes plain numbers and `em`s, nothing else. */
function length(el: Element, name: string, fontSize: number): number {
  const raw = el.getAttribute(name);
  if (raw === null) return 0;
  const n = raw.endsWith("em") ? Number(raw.slice(0, -2)) * fontSize : Number(raw);
  if (!Number.isFinite(n)) throw new Error(`rasterizableSvg: cannot read ${name}="${raw}"`);
  return n;
}

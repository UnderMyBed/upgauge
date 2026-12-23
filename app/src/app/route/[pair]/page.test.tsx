// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import RoutePage, { RouteView, generateMetadata } from "@/app/route/[pair]/page";
import { decode } from "@/lib/pivot/urlstate";
import { dataAsOf, loadAllowlist, runPivot } from "@/lib/db";
import { trailing12Query } from "@/lib/entityFacts";
import { formatLoadFactor } from "@/lib/format";
import { resolveRoutePair } from "@/lib/routePair";

/** `permanentRedirect`/`notFound` throw rather than return -- calling `RoutePage` on a slug
 * that hits either branch rejects the returned promise with that thrown Error. Narrows the
 * `unknown` catch value down to the one property both throw shapes carry, without assuming
 * anything else about it (Next does not export a typed shape for either). */
async function catchDigest(pair: string): Promise<string> {
  try {
    await RoutePage({ params: Promise.resolve({ pair }) });
  } catch (e: unknown) {
    if (e !== null && typeof e === "object" && "digest" in e && typeof e.digest === "string") {
      return e.digest;
    }
    throw e;
  }
  throw new Error(`RoutePage(${JSON.stringify(pair)}) did not throw`);
}

describe("/route/<pair>", () => {
  it("renders the route title and both airport names", async () => {
    // Scoped to `.entity .code` since M4c: the chart's subtitle names the same pair ("JFK–LAX ·
    // monthly · shaded by seats per departure"), so an unscoped getByText now matches twice and
    // throws. The header is what this test is about, and asserting on it directly is stricter
    // than the old any-match -- a page that rendered the pair only inside the chart would now
    // fail here rather than pass.
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }),
    );
    expect(container.querySelector(".entity .code")?.textContent).toBe("JFK–LAX");
    expect(screen.getByText(/Kennedy/i)).toBeDefined();
  });

  // Final whole-branch review, F5: the spec required "both airport names in the title block
  // -> /airport/<code>", and it was never carried in -- `{a.name} ↔ {b.name}` rendered as
  // plain text, in a product where no page linked to /airport/ or /route/ at all -- between them
  // 24,001 (/airport 1,054 + /route 22,947) of the sitemap's 24,226 entity URLs (24,231 with
  // `/watch` and its four presets), with zero inbound internal links. This is the fix at the one place that can carry it: both airport
  // halves of the title block link to their own /airport/<code>.
  it("links both airport names in the title block to their own /airport/<code>", async () => {
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }),
    );
    const ename = container.querySelector(".entity .ename");
    expect(ename).not.toBeNull();
    const links = [...ename!.querySelectorAll("a")];
    const hrefs = links.map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/airport/JFK");
    expect(hrefs).toContain("/airport/LAX");
  });

  it("shows DATA AS OF", async () => {
    render(await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }));
    expect(screen.getByText(/DATA AS OF/)).toBeDefined();
  });

  it("lists the carriers flying the route, by code", async () => {
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }),
    );
    const codes = [...container.querySelectorAll("tbody td.id")].map((c) => c.textContent);
    expect(codes.length).toBeGreaterThan(0);
    expect(codes.every((c) => /^[A-Z0-9]{2}$/.test(c ?? ""))).toBe(true);
  });

  it("shows the passengers stat", async () => {
    // Important 3, final whole-branch review: `routeTotals` already computed `passengers`
    // (it's the load-factor numerator) but nothing rendered it, though four docs -- CLAUDE.md,
    // features.md, system.md, and this spec's own mockup -- all listed it. Measured for this
    // route and window (same query the page runs): seats=3,459,006 pax=3,039,083. Fails if
    // the Passengers stat is removed, or if it's ever rendered from a different column
    // (e.g. seats again).
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }),
    );
    // Scoped to .stats: the carriers table below also has a "Passengers" column, so an
    // unscoped getByText would match twice and throw.
    const stats = container.querySelector(".stats");
    expect(stats?.textContent).toContain("Passengers");
    expect(stats?.textContent).toContain("3,039,083");
  });

  it("computes totals from summed parts, not by averaging the carrier rows", async () => {
    // The whole point: Sum(pax)/Sum(seats), never mean(per-carrier lf). Measured for this
    // route and window (2025-10..2026-09): seats 3,459,006, pax 3,039,083 -> 87.86%. The mean
    // of the five carrier load factors is 87.78%, so this assertion distinguishes them.
    render(await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }));
    expect(screen.getByText("87.86%")).toBeDefined();
  });

  // Fix round 1 (task-6, pre-implementation falsifiability check): the brief's own version of
  // this test asserted `link.getAttribute("href")).toContain("route%3A12478-12892")` -- i.e.
  // a percent-encoded ':' in the composite filter's key:value separator. Empirically false for
  // ANY href built through this codebase's actual machinery: a plain `<a href>` (verified) and
  // `next/link` (verified) both preserve a literal ':' through JSX -> DOM -> getAttribute, and
  // urlstate.ts's `encode()` never escapes that separator (only the key and values individually
  // go through `quote()` -- the ':' between them is a template-literal character). Forcing it
  // to `%3A` would require hand-encoding, which breaks the *real* link: `parseFilter` in
  // urlstate.ts finds the key:value separator via `raw.indexOf(":")` *before* unquoting, so a
  // pre-encoded `%3A` there makes `decode()` throw "malformed filter" the moment this link is
  // clicked -- exactly the "one click from the raw rows" promise this link exists to keep.
  // Round-tripping the real href through the real `decode()` is strictly more falsifiable than
  // pinning an encoding detail: it fails on a missing/extra filter, the wrong dimension, the
  // wrong measures, or -- the case this route specifically guards, per routePair.ts's own
  // header comment -- the id-order/alphabetical-order mismatch, since a swapped low/high would
  // decode to a *different*, wrong filter value rather than throwing.
  it("offers the same query in the Explorer", async () => {
    render(await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }));
    const link = screen.getByRole("link", { name: /Explorer/i });
    const href = link.getAttribute("href") ?? "";
    expect(href.startsWith("/explore?")).toBe(true);
    const allowlist = await loadAllowlist();
    const query = decode(href.slice("/explore?".length), allowlist);
    expect(query.dimensions).toEqual(["op_airline_id"]);
    expect(query.filters).toEqual([["route", ["12478-12892"]]]);
  });

  it("shows the legend rail", async () => {
    render(await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }));
    expect(screen.getByText("Chart legend")).toBeDefined();
  });

  it("carries the fleet-shading methodology in the rail when a chart is drawn", async () => {
    // The rail is opt-in per encoding (LegendRail's own header): /explore draws no chart and
    // must not get this group, so the page has to ask for it. Fails if `fleetMix` is dropped
    // from the <LegendRail> call here, or if it is passed a constant `false`. The per-route
    // numbers (how many types Other holds, its share) are deliberately NOT here -- they are on
    // the chart's own key, next to the swatch they describe.
    render(await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }));
    expect(screen.getByText(/darkening stack is an upgauge/i)).toBeDefined();
  });

  it("states the finding for two real airports with no service", async () => {
    // Both codes resolve; nobody flies between them. That is data, not an error.
    render(await RoutePage({ params: Promise.resolve({ pair: "BNH-JFK" }) }));
    expect(screen.getByText(/no scheduled service/i)).toBeDefined();
    const widened = screen.getByRole("link", { name: /2015-01/ });
    expect(widened).toBeDefined();
    // The accessible NAME is static JSX text ("...2015-01...") regardless of the actual
    // href -- only reading the attribute proves the link really carries the widened window.
    expect(widened.getAttribute("href")).toContain("t=2015-01:");
  });

  it("names the airports in the empty state in the same order as the header, not id order", async () => {
    // Minor, final whole-branch review: BNH-JFK is one of the 216 routes where id order
    // (JFK's airport_id is lower, so low=JFK/high=BNH) disagrees with the alphabetical
    // canonical order the header uses (BNH first). The empty-state prose used to be built
    // from low/high (id order), so it read "...John F Kennedy (JFK) and ... (BNH)" directly
    // under a header reading "BNH–JFK" -- backwards. Fails if RouteEmptyState reverts to
    // low/high instead of the alphabetically-matched a/b.
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "BNH-JFK" }) }),
    );
    const text = container.textContent ?? "";
    const bnhInEmptyState = text.indexOf("(BNH)");
    const jfkInEmptyState = text.indexOf("(JFK)");
    expect(bnhInEmptyState).toBeGreaterThan(-1);
    expect(jfkInEmptyState).toBeGreaterThan(-1);
    expect(bnhInEmptyState).toBeLessThan(jfkInEmptyState);
  });
});

// Fix round 1, Finding 1: the redirect and notFound branches had zero committed coverage --
// verified working during initial development (permanentRedirect/notFound digest inspected
// by hand) and then deleted rather than kept, which meant nothing failing if
// `permanentRedirect` regressed to a temporary `redirect()` (307) or `notFound()` were
// dropped entirely. Both thrown shapes are read from the actual Next 16 source, not assumed
// (app/AGENTS.md's warning): node_modules/next/dist/client/components/redirect.js's
// `permanentRedirect()` throws `getRedirectError(url, type, RedirectStatusCode.
// PermanentRedirect)`, whose `.digest` is the literal string
// `NEXT_REDIRECT;${type};${url};${statusCode};` -- fully distinguishable from `redirect()`'s
// 307 (`RedirectStatusCode.TemporaryRedirect`) at the digest level, so this pins the exact
// string rather than hedging. node_modules/next/dist/client/components/not-found.js's
// `notFound()` throws an Error whose `.digest` is the literal `NEXT_HTTP_ERROR_FALLBACK;404`
// (http-access-fallback.js's `HTTP_ERROR_FALLBACK_ERROR_CODE` + the fixed 404 status).
describe("/route/<pair> redirect and 404", () => {
  it("redirects a reversed pair permanently (308) to the canonical URL", async () => {
    // Fails if the redirect branch is dropped (would throw "did not throw" instead), if
    // `permanentRedirect` regresses to plain `redirect()` (digest would end ';307;' instead
    // of ';308;'), or if the target path is wrong (wrong canonical, missing '/route/' prefix).
    const digest = await catchDigest("LAX-JFK");
    expect(digest).toBe("NEXT_REDIRECT;replace;/route/JFK-LAX;308;");
  });

  it("404s an unknown airport code", async () => {
    // Fails if notFound() is removed or replaced with a silent fallback, or if
    // resolveRoutePair's "unknown code" reason stops reaching this page's notFound() branch.
    const digest = await catchDigest("ZZZZ-LAX");
    expect(digest).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
  });

  it("404s a slug that is not two codes", async () => {
    // A DIFFERENT resolveRoutePair reason (routePair.ts: "expected two airport codes joined
    // by '-'") than the unknown-code case above -- exercises a distinct code path through the
    // same notFound() call, so a future regression that special-cased only one reason would
    // still be caught here even if the "unknown code" test above kept passing.
    const digest = await catchDigest("JFK");
    expect(digest).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
  });
});

// Fix round 1, Finding 2: `truncated` and its disclosure footer were real code reachable only
// when a route's row count hits ROUTE_CARRIER_LIMIT (50) -- JFK-LAX has 5 operating carriers
// in the real trailing-12-month window (measured against upgauge.duckdb), so nothing in
// production data exercised either branch. `RouteView` (exported from page.tsx, split out of
// the default-exported `RoutePage` the same way explore/page.tsx splits `ExploreView` from
// `ExplorePage`) takes `limit` as an explicit, defaultable parameter, so these tests drive a
// real, live-database render -- genuine SQL LIMIT against genuine JFK-LAX rows, not a mock or
// a synthetic row array (this codebase has no mocks, lib/resolve.ts's header comment) -- with
// a limit small enough for the real 5-carrier result to actually reach it.
describe("/route/<pair> truncation disclosure", () => {
  it("discloses when the carrier limit is reached", async () => {
    // 5 real candidates, limit 3 -> SQL LIMIT returns exactly 3 rows, 3 >= 3. Fails if
    // `truncated`'s `rows.length >= limit` regressed to `>` (3 rows would then read as NOT
    // truncated, since 3 > 3 is false), or if the disclosure paragraph were removed.
    const pair = await resolveRoutePair("JFK-LAX");
    if (pair.kind !== "ok") throw new Error("expected JFK-LAX to resolve for this fixture");
    render(
      await RouteView({
        low: pair.low,
        high: pair.high,
        canonical: pair.canonical,
        filterValue: pair.filterValue,
        limit: 3,
      }),
    );
    expect(screen.getByText(/top 3 carriers/i)).toBeDefined();
  });

  it("does not disclose below the carrier limit", async () => {
    // Same query, a limit (50, the real ROUTE_CARRIER_LIMIT) the real 5-row result does not
    // reach. Fails if the disclosure paragraph rendered unconditionally (e.g. a `truncated`
    // that got hardcoded to `true`) -- the previous test alone could not catch that, since
    // both would then show the notice.
    const pair = await resolveRoutePair("JFK-LAX");
    if (pair.kind !== "ok") throw new Error("expected JFK-LAX to resolve for this fixture");
    render(
      await RouteView({
        low: pair.low,
        high: pair.high,
        canonical: pair.canonical,
        filterValue: pair.filterValue,
      }),
    );
    expect(screen.queryByText(/top \d+ carriers/i)).toBeNull();
  });
});

// M4c, Task 6: the mount. `AircraftMixChart` and everything under it had 262 green tests and a
// clean production build while being reachable from no route at all -- these tests, and the
// served-build checks in app/smoke.sh, are what make the component part of the product rather
// than part of the repository. What is asserted here is the WIRING: where the chart sits, which
// window it is given, and when it is drawn at all. The encoding itself (band membership vs
// shade, the COVID band, the annotation) belongs to AircraftMixChart.test.tsx and is not
// re-asserted through a live database render.
describe("/route/<pair> aircraft-mix chart", () => {
  it("draws the chart above the carriers table, not below it", async () => {
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }),
    );
    const svg = container.querySelector(".chart:not(.heatmap):not(.loadfactor) svg[role='img']");
    const table = container.querySelector("table");
    expect(svg).not.toBeNull();
    expect(table).not.toBeNull();
    // Position, not mere presence: a chart mounted under the table would satisfy every
    // existence check on this page while inverting the reading order the mockup and the
    // design system specify (the shape, then the rows that make it). DOCUMENT_POSITION_
    // FOLLOWING means `table` comes after `svg` in document order.
    expect(svg!.compareDocumentPosition(table!) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("gives the chart the FULL window, not the table's trailing 12 months", async () => {
    // The one wiring bug this mount can have that still looks completely fine on screen: a
    // chart drawn over `query.timeFrom` (the trailing 12's first month) instead of 2015-01
    // renders a perfectly plausible twelve-point stacked area under a page that claims a decade.
    // The chart's own aria-label names the window it actually drew, so it is the honest witness
    // -- read here rather than counting paths, which a shorter window would not change. Fails if
    // `fetchAircraftMix` is handed TRAILING_12_FROM.
    const asOf = await dataAsOf();
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }),
    );
    const label = container.querySelector(".chart:not(.heatmap):not(.loadfactor) svg[role='img']")?.getAttribute("aria-label");
    expect(label).toContain(`2015-01 to ${asOf}`);
  });

  it("states both windows in the window line, since the page now shows two", async () => {
    // The `.window` line used to read "Trailing 12 months · ..." full stop, which became a
    // false claim the moment a 2015-2026 chart appeared above it. Fails if either range is
    // dropped from the line, and (unlike a check for the word "chart") it fails if the chart's
    // range is stated as anything other than the window the chart is actually given.
    const asOf = await dataAsOf();
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }),
    );
    const line = container.querySelector(".window")?.textContent ?? "";
    expect(line).toMatch(/trailing 12 months/i);
    expect(line).toContain(`2015-01 → ${asOf}`);
    expect(line).toMatch(/2025-\d\d → /);
  });

  it("names the range the chart actually draws, not the range it asked for", async () => {
    // ATL-CAK filed 67 months, 2015-01 to 2022-06, and nothing since (measured). The chart is
    // FETCHED over 2015-01 -> asOf but can only DRAW to 2022-06, and the x axis ends there.
    // Stating the requested window in the visible line put "2015-01 → 2026-04" over a chart
    // that stops in 2022 -- the same fabrication as interpolating a gap (M4c final review, F1),
    // and the exact inverse of the mistake the mount comment warns about: claiming a window
    // you are not drawing. The aria-label already said "2015-01 to 2022-06"; only the text a
    // sighted reader sees was wrong.
    //
    // Falsifiable, and not merely by the presence of a date: it fails if the line reverts to
    // the requested window, because asOf (2026-04) must NOT appear in it. Paired with the
    // JFK-LAX test above, which files every month and so must still show the full window --
    // an implementation that hard-coded either range fails one of the two.
    const asOf = await dataAsOf();
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "ATL-CAK" }) }),
    );
    const line = container.querySelector(".window")?.textContent ?? "";
    // Scoped to the chart half: asOf legitimately appears in the TABLE half, which really does
    // run to 2026-04. Asserting over the whole line would fail for the right answer.
    const chartHalf = line.slice(line.indexOf("chart:"));
    expect(chartHalf).toContain("2015-01 → 2022-06");
    expect(chartHalf).not.toContain(asOf);
    expect(chartHalf).not.toMatch(/full window/);
  });

  it("still draws the history when the trailing-12 table is empty", async () => {
    // ATL-CAK: 67 months of filings, none since 2022-06 (measured). 12,489 of this database's
    // route pairs last filed before the current trailing-12 window, so this is over half of
    // them, not an oddity. Gating the chart on `!isEmpty` -- the obvious way to write the
    // mount -- would blank the only panel on the page with anything in it, and would pass
    // every other test in this file.
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "ATL-CAK" }) }),
    );
    expect(container.querySelector(".chart:not(.heatmap):not(.loadfactor) svg[role='img']")).not.toBeNull();
    expect(screen.getByText(/no scheduled service/i)).toBeDefined();
  });

  it("draws no chart at all when there is nothing in the full window either", async () => {
    // BNH-JFK: zero rows over 2015-2026 (measured). The empty state below already states that
    // finding in words and offers the widened permalink; a chart frame saying "no aircraft-type
    // filings" under it would be a second panel making the same claim. Fails if the mount
    // becomes unconditional -- which the ATL-CAK test above cannot catch, since an
    // unconditional mount passes it.
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "BNH-JFK" }) }),
    );
    expect(container.querySelector(".chart")).toBeNull();
    expect(screen.getByText(/no scheduled service/i)).toBeDefined();
  });

  it("omits the fleet-shading legend group when no chart is drawn", async () => {
    // Same page, same rail: the methodology group must follow the chart, not the route. Fails
    // if `fleetMix` is hardcoded true.
    render(await RoutePage({ params: Promise.resolve({ pair: "BNH-JFK" }) }));
    expect(screen.queryByText(/darkening stack is an upgauge/i)).toBeNull();
  });
});

describe("/route/<pair> canonical metadata (M5, Task 2)", () => {
  // `http://localhost:3000` is `@/lib/siteUrl`'s own default with `UPGAUGE_BASE_URL` unset --
  // NOT a hardcoded production hostname (fix round 1, Critical 1). See
  // `src/lib/siteUrl.test.ts` for the env-var-override case; the point under test here is
  // that the resolved PAIR is correct, not the host.
  it("declares the canonical URL for an already-canonical pair", async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ pair: "JFK-LAX" }) });
    expect(meta.alternates?.canonical).toBe("http://localhost:3000/route/JFK-LAX");
  });

  it("declares the CANONICAL (alphabetical) spelling for a reversed request, not the request", async () => {
    // The bug to exclude (task-2-brief.md): emitting the requested spelling. LAX-JFK never
    // renders this page in production (it 308s first), but the canonical tag must still name
    // the alphabetical pair, not `/route/LAX-JFK`, an already-canonical fixture cannot fail.
    const meta = await generateMetadata({ params: Promise.resolve({ pair: "LAX-JFK" }) });
    expect(meta.alternates?.canonical).toBe("http://localhost:3000/route/JFK-LAX");
  });

  it("returns no canonical for a pair that cannot resolve at all", async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ pair: "ZZZZ-LAX" }) });
    expect(meta.alternates?.canonical).toBeUndefined();
  });
});

// M9 Task 6b (og-cards FINDING 6): served `/route/JFK-LAX` and read the emitted tags -- `og:title`
// was "Upgauge" (the root layout's generic site title), not the route, because generateMetadata
// returned only `alternates.canonical`. The image already carries the entity; a pasted link's
// title did not.
describe("/route/<pair> Open Graph metadata (M9 Task 6b)", () => {
  it("carries the route pair in openGraph.title, matching the page's own heading", async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ pair: "JFK-LAX" }) });
    // Same string routeTitle() produces for `.entity .code` (asserted above) and for the OG
    // image's own title -- en-dashed, not the raw hyphenated slug.
    expect(meta.openGraph?.title).toBe("JFK–LAX");
  });

  it("states the data view honestly in openGraph.description, without a fare or real-time claim", async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ pair: "JFK-LAX" }) });
    const description = meta.openGraph?.description ?? "";
    expect(description).toContain("JFK–LAX");
    expect(description).toMatch(/US DOT T-100/);
    expect(description).toMatch(/not fares or real-time/i);
  });

  it("omits openGraph for a pair that cannot resolve at all", async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ pair: "ZZZZ-LAX" }) });
    expect(meta.openGraph).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------
// THE FLOOR PARTITION AT THIS CALL SITE (#127, review finding 1). See /carrier's copy of this
// block for why a component-level test cannot stand in for one here: `partition` defaults to
// true but /explore opts out, so a per-call-site opt-out is caught only by a test that reads
// this page's own rendered rows.
describe("/route/<pair> sorts below-floor rows last", () => {
  /** One rendered row of the carriers table: below-floor flag, and seats as the page printed
   * them (`null` for the absence marker, a different finding from 0). */
  function carrierRows(container: HTMLElement) {
    return [...container.querySelectorAll("table.data-table tbody tr")].map((tr) => {
      const seats = tr.querySelectorAll("td.num")[0]?.textContent ?? "";
      return {
        belowFloor: tr.getAttribute("data-below-floor") === "true",
        seats: seats === "\u2014" ? null : Number(seats.replace(/,/g, "")),
      };
    });
  }

  it("renders the below-floor carriers as one contiguous block at the foot", async () => {
    // MSP-PHL: 9 carrier rows in the trailing 12, 5 of them below floor.
    // MUTANT: `partition={false}` at page.tsx's DataTable -> red here only.
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "MSP-PHL" }) }),
    );
    const flags = carrierRows(container).map((r) => r.belowFloor);
    const first = flags.indexOf(true);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(flags.slice(0, first).length).toBeGreaterThan(0);
    expect(flags.slice(first).includes(false)).toBe(false);
  });

  it("still discriminates: a below-floor carrier here out-seats a scored one", async () => {
    // THE FIXTURE GUARD, AND IT IS EXECUTABLE -- this was a prose claim until the final review
    // caught that /route was the one call site the round's own remedy never reached. /airport
    // got a guard `it()`, /carrier two inline guards, /route a sentence.
    //
    // The sentence was also load-bearing and wrong: it said JFK-LAX "cannot be the fixture:
    // every carrier on it clears the floor". JFK-LAX does carry a below-floor carrier row, last
    // of five. It is unusable because the ORDERINGS AGREE there, which is the only property that
    // matters and is not the one the comment named.
    //
    // THE SUBJECT NEEDS BOTH a below-floor carrier and a scored one it out-seats. Where the one
    // below-floor carrier that mattered crosses 30 a month (or the scored ones all out-seat the
    // sparse ones) the orderings agree and the ordering half of the test above can no longer
    // fail -- which is why this is an assertion and not a comment.
    //
    // MECHANISM ON MSP-PHL, and it is the defect in one row: SY files 42,780 seats on 230
    // departures across all 12 months -- 19.2 a month, below the floor, and a trailing-12 sum of
    // 230 that a flat floor of 30 would have passed. It out-seats scored AA (33,616 seats, 257
    // departures over 7 months, 36.7 a month) and scored YX (13,528 / 178 / 4, 44.5), so the
    // measure sort puts a below-floor row at 3 of 9 and the partition has to move it. If a
    // refresh ends that, THIS goes red and the fixture moves; the test above does not quietly
    // stop testing anything. Prefer a pair whose below-floor carrier flies thinly year-round:
    // a seasonal one crosses the floor whenever the window moves.
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "MSP-PHL" }) }),
    );
    const rows = carrierRows(container);
    const seatsOf = (below: boolean) =>
      rows.filter((r) => r.belowFloor === below && r.seats !== null).map((r) => r.seats as number);
    expect(Math.max(...seatsOf(true))).toBeGreaterThan(Math.min(...seatsOf(false)));
  });
});

/** THE STAT STRIP AND THE FOOT ON AN UNKNOWABLE PAGE (#121).
 *
 * `sumTotals` restated a NULL sum as the number 0, so these pages rendered three fabricated
 * zeros -- and, because load factor and average gauge already rendered `—` (their denominators
 * were zero either way), the buggy strip read `0 · 0 · — · — · 0`. That is why every assertion
 * below reads the strip AS AN ORDERED LIST rather than looking for a dash: "the page contains an
 * em dash" was true of the buggy page too.
 *
 * The three cells are `.stats .v` in page order: Seats, Passengers, Load factor, Avg gauge,
 * Departures, Carriers, Quarantined. */
function statStrip(container: HTMLElement): string[] {
  return [...container.querySelectorAll(".stats .v")].map((n) => n.textContent ?? "");
}

describe("a route whose every filing was quarantined states absence, not zero", () => {
  // AET-AIN (Allakaket-Wainwright): ONE filing in the entire trailing 12 -- 2026-03, op_airline
  // 20333, seats 0, departures_performed 1, quarantined `zero_seats`. Fifteen route pairs have a
  // wholly-quarantined window, none a same-airport slug, so 15 is both the pair count and the
  // page count; 13 of them are a single such row and DCK-HUS and KBC-WBQ are two.
  //
  // DATASET-PINNED SUBJECT, and it expires: that row leaves the trailing 12 at asOf 2027-03, and
  // any un-quarantined filing on the pair inside the window ends the property sooner -- AET-AIN's
  // only other filing is 2023-11. When this reddens, re-derive a pair whose trailing-12
  // `SUM(seats) FILTER (WHERE NOT is_quarantined)` is NULL over exactly one quarantined row (the
  // singular assertion below needs exactly one), preferring the latest such row on a pair that
  // rarely files.
  //
  // MUTANT: restore `?? 0` inside `sumColumn` -> the first five read
  // `["0", "0", "—", "—", "0"]` -> red.
  // MUTANT: remove the `??` but fold on `+` -> identical output -> red. Two mutants, one
  // assertion, and #121 exists because fixing only the first leaves the second.
  it("renders the five measures as absence and keeps the counts", async () => {
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "AET-AIN" }) }),
    );
    expect(statStrip(container)).toEqual(["—", "—", "—", "—", "—", "1", "1"]);
  });

  // THE PROSE THAT EXPLAINS THE DASHES. "1 quarantined row excluded from these totals" is a
  // compound claim whose second clause is false here: there are no totals for it to have been
  // excluded from, and the Carriers count is a count OF the excluded row rather than a figure
  // net of it. Same split `airport/[code]/page.tsx` makes.
  // MUTANT: drop the `totals.seats === null` branch -> the foot claims the exclusion -> red.
  it("explains the dashes instead of miscounting them", async () => {
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "AET-AIN" }) }),
    );
    const feet = [...container.querySelectorAll(".foot")].map((n) => n.textContent ?? "").join(" ");
    expect(feet).toContain("Every filing on AET–AIN in this window is quarantined");
    expect(feet).toContain("1 row, each having failed an invariant");
    expect(feet).not.toContain("excluded from these totals");
    // Singular, on the only prose left explaining five em dashes.
    expect(feet).not.toContain("1 rows");
  });
});

describe("a route that filed nothing in the window states absence too", () => {
  // THE OTHER ABSENCE, and the wider one: 12,489 route pairs last filed before this window.
  // Their sums are unknowable for a reason quarantine had no part in, and the two must stay
  // separable -- a consumer keying on "the sum is null" alone answers the wrong one of them, and
  // answers it on the 12,489 rather than the 15.
  // MUTANT: seed `sumColumn` at 0 -> `["0", "0", "—", "—", "0", "0", "0"]` -> red.
  it("renders the measures as absence while still stating the counts", async () => {
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "ATL-CAK" }) }),
    );
    expect(statStrip(container)).toEqual(["—", "—", "—", "—", "—", "0", "0"]);
  });

  // The foot must claim NO exclusion -- nothing was quarantined and there is nothing to have
  // been excluded from -- and must NOT blame quarantine, which had no part in this absence.
  // `RouteEmptyState` carries the real finding.
  // MUTANT: key the clause on `totals.seats === null` alone -> "Every filing on ATL–CAK in this
  // window is quarantined — 0 rows", a finding invented on 12,489 pages to fix it on 15 -> red.
  it("names neither an exclusion nor quarantine, and leaves the finding to the empty state", async () => {
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "ATL-CAK" }) }),
    );
    const feet = [...container.querySelectorAll(".foot")].map((n) => n.textContent ?? "").join(" ");
    expect(feet).not.toContain("excluded from these totals");
    expect(feet).not.toContain("is quarantined");
    // The derived-measure disclosure is not optional and must survive an empty clause.
    expect(feet).toContain("never averaged");
    expect(screen.getByText(/no scheduled service/i)).toBeDefined();
  });

  // The negative, on a page with real traffic -- without it every check_not above could pass
  // against a page that had stopped rendering a stat strip at all.
  it("still states real figures on a route that filed", async () => {
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }),
    );
    const strip = statStrip(container);
    expect(strip).toHaveLength(7);
    expect(strip.slice(0, 5)).not.toContain("—");
    const feet = [...container.querySelectorAll(".foot")].map((n) => n.textContent ?? "").join(" ");
    expect(feet).toContain("excluded from these totals");
  });
});

describe("/route/<pair>: the legend rail follows the CHART, not the rows (#123)", () => {
  // ONE GATE PER CALL SITE, not one per rule. `mixChartDraws` is a single predicate, but each
  // page decides for itself whether to pass it to `<LegendRail>` -- and reverting any ONE of
  // those four call sites to `hasMix` is a live defect on that surface alone. A rule-level test
  // cannot see that: CLAUDE.md's "enumerate the matrix per CALL SITE".
  //
  // DATASET-PINNED SUBJECT. IND-OGG files exactly ONE month (2019-07, one row, 364 seats) over the
  // whole window, so its stacked area has a degenerate x domain and `AircraftMixChart` prints its
  // absence note instead. JFK-LAX is the file's standing many-month subject.
  // A pair that has filed nothing since is the stable choice: a subject whose one month is recent
  // is new service, and its second month turns the chart on.
  // If this reddens after a BTS refresh, re-derive a one-month subject rather than deleting the
  // test: the pair with `count(DISTINCT year_month) = 1` in `fct_segment_month`.
  it("renders NO fleet-shading group for a subject whose chart cannot draw", async () => {
    const { container } = render(await RoutePage({ params: Promise.resolve({ pair: "IND-OGG" }) }));
    const rail = container.querySelector("aside.legend")!;
    expect(rail.textContent).not.toContain("Fleet shading");
    expect(rail.textContent).not.toContain("COVID is in the window on purpose");
    // NOT VACUOUS: the rail is mounted and the chart really did decline to draw. Without these
    // a page that failed to render at all would satisfy both negatives above.
    expect(rail.textContent).toContain("Gauge rail");
    expect(container.querySelector(".chart svg[role='img']")).toBeNull();
  });

  it("DOES render it for a subject whose chart draws", async () => {
    // The positive control. It passes under the bug -- which is exactly why the absence
    // assertion above is the one that catches it -- but without it, deleting the group outright
    // would satisfy every negative in this file.
    const { container } = render(await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }));
    const rail = container.querySelector("aside.legend")!;
    expect(rail.textContent).toContain("Fleet shading");
    expect(container.querySelector(".chart:not(.heatmap):not(.loadfactor) svg[role='img']")).not.toBeNull();
  });
});

// The seats-by-month heatmap (#7) is drawn from the mix chart's own rows, so it belongs directly
// under that chart: what is asserted is the MOUNT -- that it renders on this page, in document
// order after the mix chart, with its own accessible name. The grid itself belongs to
// SeasonalityHeatmap.test.tsx and seasonality.test.ts.
describe("/route/<pair>: the seats-by-month heatmap", () => {
  it("renders under the aircraft-mix chart, with its own accessible name", async () => {
    const { container } = render(await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }));
    const mixChart = container.querySelector(".chart:not(.heatmap):not(.loadfactor)");
    const heatmap = container.querySelector(".chart.heatmap");
    expect(mixChart).not.toBeNull();
    expect(heatmap).not.toBeNull();
    // Order, not presence: a heatmap mounted above the chart it is read against satisfies
    // every existence check here.
    expect(mixChart!.compareDocumentPosition(heatmap!) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    // The svg exists only when the grid is drawn, so a `truncated` flag wired to the wrong
    // value (the grid replaced by its can't-be-stated note) fails here too.
    const label = heatmap!.querySelector("svg[role='img']")?.getAttribute("aria-label") ?? "";
    expect(label.startsWith("Seats by month, ")).toBe(true);
  });

  it("spans exactly the window the mix chart above it states", async () => {
    // The two charts are one set of rows, so their windows are one window. ATL-CAK, not JFK-LAX:
    // it stopped filing in 2022-06, so its window is neither the full-window default nor
    // `DATA AS OF`, and a span computed from anything but the filed months cannot match it.
    const { container } = render(
      await RoutePage({ params: Promise.resolve({ pair: "ATL-CAK" }) }),
    );
    const windowOf = (sel: string) =>
      container
        .querySelector(sel)
        ?.getAttribute("aria-label")
        ?.match(/(\d{4}-\d{2}) to (\d{4}-\d{2})/)
        ?.slice(1, 3);
    const mixWindow = windowOf(".chart:not(.heatmap):not(.loadfactor) svg[role='img']");
    expect(mixWindow).toBeDefined();
    expect(mixWindow![1]).not.toBe(await dataAsOf());
    expect(windowOf(".chart.heatmap svg[role='img']")).toEqual(mixWindow);
  });
});

// The mount only: the encoding belongs to LoadFactorChart.test.tsx and loadFactorPlot.test.ts.
describe("/route/<pair>: the load-factor chart", () => {
  it("renders under the heatmap, named for this page's subject", async () => {
    const { container } = render(await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }));
    const heatmap = container.querySelector(".chart.heatmap");
    const loadFactor = container.querySelector(".chart.loadfactor");
    expect(heatmap).not.toBeNull();
    expect(loadFactor).not.toBeNull();
    expect(heatmap!.compareDocumentPosition(loadFactor!) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    // The svgs exist only when the lines are drawn, so a wrong `truncated` flag fails here too.
    const labels = [...loadFactor!.querySelectorAll("svg[role='img']")].map(
      (svg) => svg.getAttribute("aria-label") ?? "",
    );
    expect(labels).toHaveLength(3);
    for (const label of labels) {
      expect(label.startsWith("Load factor by month, JFK–LAX, ")).toBe(true);
    }
  });

  it("states the latest month's load factor as the pivot computes it", async () => {
    // A second path to the figure: the chart divides sums it folded itself, the pivot divides in
    // SQL over the one month. Fails if the page hands the chart another subject's rows.
    const asOf = await dataAsOf();
    const resolved = await resolveRoutePair("JFK-LAX");
    if (resolved.kind !== "ok") throw new Error(`JFK-LAX resolved to ${resolved.kind}`);
    const { rows } = await runPivot({
      ...trailing12Query({
        dimensions: ["route"],
        filters: [["route", [resolved.filterValue]]],
        asOf,
        limit: 2,
      }),
      timeFrom: asOf,
    });
    expect(rows).toHaveLength(1);
    const { container } = render(await RoutePage({ params: Promise.resolve({ pair: "JFK-LAX" }) }));
    const key = [...container.querySelectorAll(".chart.loadfactor .ckey span")].map(
      (s) => s.textContent,
    );
    expect(key).toContain(`Month · ${asOf} ${formatLoadFactor(rows[0].load_factor as number)}`);
  });
});

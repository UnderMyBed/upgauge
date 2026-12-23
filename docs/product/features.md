# Feature set

## The Explorer — the base layer (build this first)

A pivot surface: pick dimensions, measures, filters, time range → table + chart.

**Dimensions:** month/quarter/year · operating carrier · **carrier grouping (operating vs.
mainline-group toggle)** · origin · dest · route · **city market** · origin/dest state ·
aircraft type · aircraft group · distance group

**Dimension columns display codes, not the catalog's ids.** A carrier column shows `DL`,
not `19790`; an airport column shows `SEA`; `route` shows `PDX–SEA`. City market has no code
of its own, so its name renders directly. The full cell rule — and why the code is current
identity rather than a point-in-time filing — lives in `docs/design/system.md`'s "The data
table" section.

**Then the things that make it good:**

1. **URL-encoded query state.** Every view is a permalink. The entire growth mechanic for a
   nerd tool — people paste links into forums and Discords. Don't skip it.

   **The encoding is a frozen public contract from the first shipped link.** Once permalinks are
   in forum posts, changing the format breaks them, and nobody will report it. So:

   - **Short, stable keys**, frozen from the first shipped link. Not a base64 JSON blob: that
     is opaque in a forum, unreadable at a glance, and impossible to hand-edit — and
     hand-editing a permalink is exactly what this audience does. Reference implementation:
     `pipeline/urlstate.py` (`encode`/`decode`); the TypeScript port must match it exactly.

     | Key | Meaning | Example | Required? |
     |---|---|---|---|
     | `v` | version | `v=1` | yes |
     | `k` | grain | `k=seg` / `k=route` | yes |
     | `d` | dimensions, comma-separated | `d=year_month,op_airline_id` | yes |
     | `m` | measures, comma-separated | `m=seats,load_factor` | yes |
     | `t` | time range | `t=2024-01:2024-12` | yes |
     | `f` | filter, repeatable | `f=origin_airport_id:14771,13487` | no |
     | `s` | sort, `-` prefix = descending | `s=-seats` | no |
     | `n` | limit | `n=50` | no — defaults to `100` |
     | `g` | grouping | `g=op` / `g=ml` | no — defaults to `op` (operating) |

   - **Versioned** (`v=1`), so a future incompatible change can migrate rather than silently
     misread an old link.
   - **Decode is total.** An unknown key, a duplicate non-`f` key, or a dimension not on the
     allowlist, is a rejection with a message — never a silent drop to a default or a silent
     last-wins. A permalink that quietly renders a *different* query than it encodes is worse
     than one that errors, because the screenshot still looks authoritative. This does *not*
     extend to `n`/`g` being merely absent: those two keys have a documented default (above)
     that both `encode` and a hand-editor can legitimately omit, and applying it is not the
     kind of silent misreading the totality rule targets — a value that *is* present and
     invalid is still rejected the same as any other key. Identifier/structural validation
     (unknown dimension, measure, sort key, grain, grouping, empty lists, non-positive limit, and
     a filter value that cannot cast to its dimension's column type) is reused as-is from
     `pipeline.pivot.render_pivot` — one allowlist, not two. URL syntax
     that `render_pivot` can't see (`v` itself, unknown or duplicate query-string keys, the
     shape of `t` and `f`, `n`/`v` as integers) is validated in the codec.
   - **The SERVER admits less than the codec parses, and that is a separate contract.** The port
     above must match `pipeline/urlstate.py` exactly, so the bounds a *deployment* needs do not
     live in it: `app/src/lib/pivot/bounds.ts` additionally refuses a `t` outside the months this
     dataset covers, a `t` that ends before it starts, an `n` above 1000, a repeated token in `d`
     or `m`, and any value spelled other than the one way `encode()` writes it — `n` and `v` as a
     plain decimal, and `t`, `k`, `d`, `m`, `s`, `g` with no percent-encoding at all. Every extra
     spelling is one more CDN cache entry for an identical page, and the codec cannot see them:
     it unquotes each value before checking its shape, so `n=0025`, `n=%32%35`,
     `t=2015-01%3A2015-12` and `t=%32015-01:2015-12` all decode to something already admissible.
     **`f` is exempt from the spelling rule**, because percent-encoding is that key's own escape
     mechanism (next bullet) — but a filter value on an integer-typed dimension is still bounded, by
     `render_pivot` rather than by `bounds.ts`: it must be a canonical whole number inside the
     column's width, or the query is rejected before it can reach DuckDB.
     `/explore` renders all of these as the same named error as any other bad permalink;
     `/api/pivot` answers 400. Nothing `encode()` produces is affected, and no permalink this app
     has ever shipped is — a test decodes all nine goldens and every hardcoded `/explore` href in
     the app, and a served-build check follows the `encode()`-built Explorer link an entity page
     actually emits, to keep that true. Why it is not in the codec, and what stays open (`f`):
     `docs/architecture/hosting.md` § "`/explore`'s query VALUES".
   - **Filter values are percent-encoded individually**, because they are the one piece of
     free text in the format and can legally contain the delimiters (`,`, `:`, `&`, `=`) the
     format itself uses. This is what makes the raw query string load-bearing: once a web
     framework decodes or re-encodes the query, a data `,` and a structural `,` are the same
     byte and the distinction is gone for good. Both server entry points therefore read the
     untouched request line via `proxy.ts`, never `searchParams` and never a normalized
     `request.url` — see
     [hosting.md § `proxy.ts` is load-bearing](../architecture/hosting.md#proxyts-is-load-bearing--both-query-entry-points-break-without-it),
     which records the measured failure this caused on both `/explore` and `/api/pivot`. Every other key carries plain allowlisted-identifier text and needs
     no escaping. Decoding never uses `urllib.parse.parse_qsl` — see the "Escaping" section
     of `pipeline/urlstate.py`'s module docstring for why an eager, whole-string unquote
     would silently corrupt a percent-encoded structural comma.
   - Round-trip tested both directions: `state → url → state` and `url → state → url` —
     including a filter value containing a comma, an ampersand, and a percent sign, and both
     `grain="route"` and `grouping="mainline"` (not just the defaults).
2. **CSV / Parquet export of any result.** Nerds want the data, not just the picture.
   **Unbuilt**: nothing in the app emits either format, on the result header or anywhere else
   (`docs/design/system.md` § The Explorer). The permalink is the only export that ships.
3. **Compare mode.** Pin 2–5 entities (routes, carriers, airports, *aircraft types*) and
   overlay on one chart. Most-requested feature in every data explorer ever built.
4. **Load-factor chart, monthly and rolling 12.** On every entity page — `/route`, `/carrier`,
   `/airport` and `/aircraft` — directly under the seasonality heatmap. A thin line is each
   month's load factor and a bold line is the 12 months ending there: rolling 12 removes the
   seasonality that makes a monthly line a sawtooth. Both lines are always drawn, so there is no
   toggle. It is computed from the aircraft-mix chart's own rows, as a ratio of sums, so it adds
   no query. The bold line needs 12 consecutive months, which most routes never file; the chart
   then draws the thin line and says why. `/explore` has no rolling measure. Encoding:
   `docs/design/system.md` § Load factor.
5. **Seasonality heatmap.** Seats by month, one row per year, on every entity page — `/route`,
   `/carrier`, `/airport` and `/aircraft` — directly under the aircraft-mix chart. It is drawn
   from that chart's own rows, so it adds no query and a month's cell and that month's stack
   height are one number; it shows the year-over-year shape the stack cannot, because the stack
   never puts a July beside the July before it. An unfiled month is a hairline cell and a wholly
   quarantined one is marked unknown, never a pale "low" fill. It encodes **seats, not load
   factor**: how full those months flew is the load-factor chart's to say. Encoding:
   `docs/design/system.md` § Seasonality heatmap.
6. **Generic Top-N builder.** "Top N `<dimension>` by `<measure>` in
   `<period>`" is an existing pivot query, not a new one: one dimension, sorted descending on
   a measure, limited (`app/src/lib/topn.ts`'s `topNQuery`/`topNPermalink`, plus `DataTable`'s
   `rank` prop). The `/watch` presets are **not** saved instances of it — every
   `meta_pivot_measures` row is a single-window aggregate and the presets need deltas against
   `mart_route_health` — they share only the rank column.
7. **The omnibox.** `/search?q=...` (`app/src/lib/search.ts`,
   `app/src/app/search/page.tsx`, `sql/03_queries/search_by_name.sql`). One field resolving
   `PDX` · `Portland` · `Alaska` · `AS` · `A220` · `PDX-AUS`. Sounds trivial. It is the whole
   UX. Resolution order: a route-pair pattern (`-`, an en dash, or a space, case-insensitively)
   → an exact code in any of the three namespaces → a name substring across all three. A
   unique match 307-redirects (not 308 -- this is a live resolution over data that can change,
   not a second spelling of one fixed URL); no match names the query and the namespaces
   checked, offering the Explorer; an unbounded substring hit list discloses the cap (50) and
   the true count rather than truncating silently.

   **A code can be a real match in two namespaces at once, and the omnibox must not silently
   pick one.** Measured, fact-present, `is_latest`-scoped: exactly three codes are both an
   airport and a carrier -- `LNY` (Lanai Airport / Western Aircraft dba Lanai Air), `NEW`
   (Lakefront / New England Airlines Inc.), `WST` (Westerly State / Friday Harbor Seaplanes).
   `LNY` is the sharpest of the three: the carrier is named after the airport, so a
   silently-chosen answer would still read as plausible -- the same failure shape as the `AUS`
   airport-id collision and `/aircraft/CE-180`'s two-BTS-codes-one-short-name collision,
   documented in `docs/data/invariants.md` § Entity resolution. All three codes render as a
   two-way choice instead. Airport ∩ aircraft and carrier ∩ aircraft are both 0 today, but that
   is a property of the current dataset, not a structural guarantee, so the guard checks every
   namespace rather than trusting the count.

   A name substring ranks a result whose name STARTS WITH the query above one that merely
   contains it, ties broken by the underlying query's own order -- no fuzzy distance, no
   traffic-based boost, both of which are numbers nobody could justify. `Portland` matches
   four fact-present airports, not three -- `HIO`, `PDX`, `PWM` (Maine, not Oregon), `TTD` --
   and `Alaska` returns 8 rows (`DUT` Unalaska Airport plus 7 carriers) where the ranking is
   what puts `AS` Alaska Airlines ahead of the `DUT` substring false positive.
8. **Methodology surface.** The class filter, operating-carrier keying, the lag, the
   quarantine rules. Trust feature; also free SEO content. The design session may fold this
   into the UI rather than a standalone page.

## Entity pages (canonical hubs, good for SEO)

| Route | Contents |
|---|---|
| **`/route/PDX-AUS`** | Title block (both airport names), a stat strip (seats, passengers, load factor, avg gauge, departures, carrier count, quarantined count — load factor and avg gauge computed as ratios of the summed rows, never averaged), **the aircraft-type-mix chart** with the seats-by-month heatmap and the load-factor chart under it, a carriers table (one row per operating carrier over the trailing 12 months, resolved to codes, not ids), a link into the Explorer for the identical query, and the legend rail. **The chart and the table cover different windows and the page says so**: the chart is the full 2015-01 → `asOf`, because a twelve-point fleet-mix stack shows nothing (the A321's rise on JFK–LAX takes eight years to read); the table is the trailing 12. The chart is drawn whenever the route has any filings in the full window — including when the trailing-12 table is empty, which is 12,489 of 23,483 pairs (measured), i.e. the common case, not an edge one. A pair with nothing in either window draws no chart at all: the empty state already states that finding in words, and a second panel repeating it is card soup. **Months the pair filed nothing in break the area rather than being drawn across or zero-filled**, and the chart says how many there were — 62% of pairs have at least one, and HNL–LAS's six fall inside the COVID band. |
| **`/airport/SEA`** | The same shape as `/route`, with one thing that changes every figure on it: **an airport is both endpoints.** Every stat, row and chart band counts `origin = X OR dest = X`, and the page says so in words. An origin-only page is not visibly broken — it renders everything in the right shape and is silently about half the airport (SEA reads 26,749,602 seats instead of 53,453,605). Stat strip adds **Destinations** (145 at SEA: distinct other endpoints, counted once each, excluding SEA itself — its own same-airport filings stay in every measure because they are real activity). Table is one row per carrier over the trailing 12; chart is the full window, stacked by aircraft type. **The Explorer link is ONE link** — `endpoint_airport_id` (filter-only, `filter_mode='either'`) compiles `origin OR dest` directly, so the link reproduces the page's own 53,453,605-seat figure rather than a half of it. Without that dimension the page can only offer two half-links. The network map (below) is now built too — still unbuilt here: capacity YoY, carrier share, routes added/dropped. |
| **`/carrier/DL`** | The same shape again, one dimension over: the table is **aircraft types operated** (17 for DL), because the fleet is this product's subject. Below it, **Top routes** and **Top origin airports** — DL's first two callers of the Top-N builder (`app/src/lib/topn.ts`) — rank the 1,825 distinct routes and, headed exactly that rather than "airports served," the **184 origin-only** airports DL touches over the trailing 12 months. Origin-only, not either-endpoint, is load-bearing here, but not because the filter is missing — `endpoint_airport_id` exists and `/airport` uses it. The real reason: ranking airports means grouping BY the endpoint dimension, and `endpoint_airport_id` is `filter_only` (it can narrow a query to one fixed airport, which is exactly what `/airport` needs, but it is rejected as a grouping dimension the same way it would double-count a row into both its origin's and its dest's group) — so this table stays origin-only until a groupable either-endpoint dimension exists, which is on no current backlog list. DL's either-endpoint count is 185 against 184 origin-only, a small gap today but not a guarantee. Two things this page has to say out loud, and does, on every carrier and whether or not it has a table: **"Operated, not marketed"** — a DL-branded regional flown by Endeavor is counted under `9E`, and there is no marketing-carrier field to infer one from — and that the code and name are BTS's **current identity**, not what the airline filed under at the time. 39% of carriers have no rows in the trailing 12 (VX stopped filing in 2018-03) and still get a full-window chart, with the seats-by-month heatmap and the load-factor chart under it. **The network map** is here too, drawing one aircraft type at a time — `?type=<aircraft slug>`, picked from the fleet table above it, with a named refusal for a value that resolves to nothing or to more than one airframe (`CE-180` is two real Cessnas, and the page names both rather than choosing). Clearing the filter returns to a picker with no map, because a carrier's whole fleet on one map is the hairball the Maps table below rules out. Still unbuilt: the operating vs. mainline-group toggle, gainers/losers. |
| **`/aircraft/B737-8`** | **The differentiator, and the first page whose chart is not the same chart.** A page that *is* one aircraft type makes the type stack degenerate — one band — so it stacks by **operating carrier** instead: who adopted this type, and when. The ramp then encodes *configuration* rather than fleet, which `/route` cannot separate (A321nXLR over the full window 2015-01 → 2026-09: UA at 150.0 seats/departure, F9 at 230.0 — a 53% spread on the same airframe, across every carrier that filed the type — `docs/design/system.md` § Charts tabulates two more), and the legend rail's wording travels with it. The seats-by-month heatmap and the load-factor chart sit under the chart, both summing the carrier bands into the type's monthly totals. **The URL slug is not the BTS code and not the short name either**: 15 of the 112 fact-present short names carry a `/` or a space, so `/aircraft/A320-1/2` is two path segments and can never be a page — `/` and space become `-`, uppercased. `/aircraft/CE-180` names two airframes that both really flew and is a 404 that names and links both rather than picking one. The network map (below) is now built too, so **where it flies** is answered one carrier at a time; still unbuilt here: stage length. |

**`/route/<pair>`'s URL is alphabetical by airport code** (`/route/BNH-HPN`, not the storage
order `HPN-BNH`) — predictable from the two codes alone, no database lookup needed. A
non-canonical but resolvable pair (`/route/LAX-JFK`, `/route/HPN-BNH`) 308-redirects to the
canonical form; an unresolvable code 404s naming it; two real airports with no scheduled
service in the window render a 200 with the finding stated in words and the widened-to-2015
window offered, never a blank panel or a silent fallback. Full mechanics, including why the
naive `origin/dest IN (...)` filter is wrong (18,895-seat inflation, measured on JFK–LAX):
[`../architecture/pipeline.md` § Route slugs](../architecture/pipeline.md#route-slugs-two-orderings-that-are-not-the-same-thing).

**All four entity pages keep that contract**, so the URL rules are worth stating once: one
canonical URL per entity, every other spelling 308s to it (`/airport/sea`, `/carrier/dl`,
`/aircraft/a320-1-2`), and a 404 always names the offending code and says *which* of the ways it
failed — an unknown code and a real one this domestic-only dataset carries no rows for are
different findings, and `/route/JFK-LHR` and `/airport/LHR` both say so. **Only what resolves is
CDN-cached**: 200s and 308s get `HTML_CACHE` (`s-maxage=3600` for `/explore` and all four
entity pages, shorter than the project's 30-day value — see the citation below), 404s
get `no-store`, because a 404 here is a statement about the current dataset and the dataset is
rebuilt monthly ([`../architecture/hosting.md`](../architecture/hosting.md)). **The carrier 404
makes the same split the other three do**: `sql/03_queries/
lookup_carrier_code_exists.sql` mirrors the airport version, so `/carrier/ZZ` 404s "unknown
carrier code" and `/carrier/PA` 404s "recognized by BTS ... none of which has filed", naming
all three of `PA`'s holders (two really are Pan American, the third — Florida Coastal Airlines —
merely shares the code) rather than picking one.

**The pages cross-link.** Every resolved dimension cell in every table — `/explore` and
all four entity pages, since they share the one `DataTable` component — links to the entity
page it resolves to: `/route/JFK-LAX` names Delta and now links to `/carrier/DL`, `/carrier/DL`
names an aircraft type and links to `/aircraft/<slug>`, and so on. A cell links only when it
resolved to a real code and that dimension has a page — a city market, an unresolved id, or a
bare `year_month` never gains a fake link. `/explore`'s route cell is the one dimension that is
not a single id (its `column_expr` spans two airport columns), so its link is built and checked
separately, and it is where the sharpest trap in this area lives: the cell displays the
two codes in **airport-id** order but the canonical `/route/` URL is alphabetical by **code**,
and those two orderings disagree for 216 of 22,947 pairs (`CLAUDE.md`) — reusing the
displayed order as the link would be silently wrong for every one of the 216. That same cell is
also the one that must *refuse* to link: 536 same-airport pairs carry real traffic but
`/route/ORD-ORD` is a 404 by design, so a route cell whose halves match renders as text. Full
mechanics: `docs/design/system.md` § The data table.

**Three links live outside the tables**, because the tables alone left the graph half-connected —
`/airport/` and `/route/` are 24,001 of the sitemap's 24,231 URLs, and without those links they
carry no inbound internal link at all — crawlable but not browsable. So `/route/<pair>`'s title
block links both airport names to `/airport/<code>`, and the top bar's wordmark links home from
every page. Nothing but walking the graph from the front door finds a gap like this; no
per-page review can.

**The third link exists because `/watch` was an island too.** With **zero** inbound internal
links — nothing outside `app/src/app/watch/`, `lib/watch.ts`, `proxy.ts` and `sitemap.ts`
referencing it — the product's entire editorial surface is reachable only by typing the URL or
through `/sitemap.xml`. The top bar carries a standing `/watch` link (`TopBar`'s `nav.nav`, `prefetch={false}` for the wordmark's own reason), which
covers all eleven pages in one place, and the front door names it in prose. `TopBar.test.tsx`'s
"links to /watch from every page" is what makes removing it red. **The lesson generalizes: a
new top-level route is not shipped until something already-reachable links to it**, and neither
`sitemap.ts` nor a `QUERY_ROWS` row counts, because both are satisfied by a page no visitor
can navigate to.

> **Build the aircraft-type-mix chart before the load-factor chart.** Everyone does load
> factor. The gauge story is what makes this yours.

## Maps

Tied to entities, never global. A global all-routes map is a hairball.

| Map | Encoding | Why |
|---|---|---|
| **Airport network** `/airport/PDX` — **built** | Arcs from one node; weight = seats, style = LF | A **year track** (`?y=<year>`) → step through the network growing/contracting one server-rendered permalink at a time. The screenshot people post. |
| **Carrier network** `/carrier/OO` — **built** | One aircraft type at a time; weight = seats, style = LF | "Every route SkyWest flies the E175 on" is one filter and a legible map. The type is required rather than optional: a carrier's entire fleet on one map is the hairball this table rules out, so the unfiltered page is a picker and no arcs. |
| **Aircraft type** `/aircraft/B737-8` — **built** | One carrier's routes on this type; `?carrier=` is required, never defaulted | Genuinely novel. The type page inverts the question — who flies this metal, and where — and the picker ranks the type's operators by seats before you choose one. |
| **Diff map** `/carrier/AS` — **built** | Added vs. dropped vs. downgauged, as three small multiples; category encoded by **position** | Death Watch + Birth Tracker rendered *spatially*. 10× more visceral. Added is **re-entry**, not first appearance, and a dropped pair is dropped by that carrier, not by the industry — the grain is a carrier–route pair, and the panels say so. |

**Skip:** a map on the route detail page. A single arc is not information.

**Tech: not deck.gl, not MapLibre**, though the obvious reach is deck.gl's `GreatCircleLayer`
over a MapLibre basemap. The airport network map is a from-scratch,
dependency-free, server-rendered SVG engine (`app/src/lib/map/`) — the same
"in the served HTML, visible with JS off" property the aircraft-mix chart established,
extended to a map. No tiled basemap, ever, same reasoning as below, but also no map *library*
at all: a great-circle arc drawn over a projected, pre-simplified Natural Earth coastline
(`docs/design/system.md` § The map has the full account). All four maps in the table above
run on that one engine — none of them needed a client-side mapping library, which is what the
from-scratch engine was for.

**Why each map is worth building stays here; when it happens lives in the
[tracker](https://github.com/UnderMyBed/upguage/issues).** This table is design rationale, not
a schedule.

> 💰 **No tiled basemap.** Mapbox tiles are usage-priced. Render a **Natural Earth
> coastline/state GeoJSON** as a static layer beneath the arcs — zero tile cost. If you later
> want real tiles, use **PMTiles**: one file on object storage, no tile server.

## Insight presets (`/watch`)

Four leaderboards over `mart_route_health` with editorial framing. Each row links back into the
Explorer for the raw monthly rows behind it. Ship whichever three are ready first; **lead with
Gauge Watch.**

**Not saved Explorer queries**, however much they look like it. They cannot be: every
`meta_pivot_measures` row is a single-window
aggregate and **no pivot measure expresses a delta** (there is no `gauge_delta` in the
catalog), while every preset here ranks on one — Δ load factor, log Δ gauge — against the prior
12 months, which only `mart_route_health` computes. The presets share `DataTable`'s rank column
with the generic Top-N builder (`app/src/lib/topn.ts`) and nothing else. The claim is checkable
by any reader who tries to reproduce Gauge Watch in `/explore` and cannot.

- **Gauge Watch** — biggest upgauges/downgauges, trailing 12mo. *The differentiator.*
- **Empty Planes** — lowest trailing-12 load factor, with a `gauge_t12 >= 50` floor. *The
  hook.* "Seasonally-adjusted" is the wrong description for `lf_t12`: it
  is a trailing-12-month **sum** of passengers over seats, not a seasonally-decomposed model,
  so a full year of months is already summed together and seasonality is gone by construction
  — there is no separate adjustment step, and no code computes one. The `gauge_t12 >= 50` floor
  excludes very-small-aircraft operators (e.g. a 9-seat commuter) whose load factor swings
  wildly on a handful of passengers and would otherwise dominate a "lowest LF" ranking with
  noise rather than a genuinely underperforming route.

  **`gauge_t12 >= 50` is Empty Planes' own floor; the DEPARTURE floor is not.** The departure
  floor belongs to `mart_route_health` — 30 performed departures per month *flown*,
  `t12_departures_performed >= 30 * t12_months_flown`, applied as the mart's admission gate — so
  it holds on **all four** presets, not this one, and the page states it on all four
  (`DeparturesFloorNote`, `app/src/app/watch/[preset]/page.tsx`). `gauge_t12 >= 50` is the
  per-preset one: Empty Planes and Death Watch both apply it, Gauge Watch and Route Birth
  Tracker do not, so it is disclosed on the two pages that apply it and the departure floor is
  disclosed on all four.

  **The preset's own `t12_departures_performed >= 360` predicate is deleted, not restated as a
  rate.** The mart's window is twelve months, so `t12_months_flown <= 12` and
  `>= 30 * t12_months_flown` is at most 360: every row admitted by the mart's rate floor already
  clears any rate the preset could restate, making `>= 360` a strict **subset** of the gate above
  it. A restated version would have removed no row, and declaring the floor twice in two places
  is exactly the defect #134 closed. A page that enumerates its filters and omits one cannot be
  reproduced from what it says — but a page that states the same floor twice is not more
  reproducible, only harder to keep true.
- **Route Birth Tracker** — a carrier × O&D pair that filed **nothing in the prior 12 months**
  and something in the trailing 12. Label it **re-entry, not first appearance** — and
  emphatically not "first appearance since 2015", which the query cannot support.
  `watch_new_routes.sql` selects
  `p12_months_present = 0` and nothing else; `mart_route_health` carries **no lookback past the
  prior 12 months**, so the query cannot distinguish a brand-new route from a resumed one.

  Measured on the 2026-09 warehouse: **165 of the 303 qualifying rows (54.5%) filed in at least
  one month before the p12 window**, including **18 of the 25 the page renders**. Worst case
  `9E DTW–MBS` — **108 distinct months before that window, first filed 2015-01** — which "first
  appearance since 2015" presents as brand-new service. Also `B6 AUS–FLL` (99 months),
  `OO ORD–PAH` (96), `B6 FLL–MSY` (94). The old reasoning here ("a route flown in 2014 and
  resumed in 2019 looks new") had the right failure mode and stopped one rung too high: a route
  flown in **2023** and resumed in 2025 looks new too, and that is more than half the rows. The
  mirror-image limitation is unchanged — a carrier–route that stopped and resumed *within* the
  p12/t12 windows has some p12 presence and never appears here at all.

  **And the grain is the pair, not the route — so "nobody flew it last year" is false too.**
  `mart_route_health` is one row per **(op_airline_id, undirected route)**, which is why this
  bullet says "carrier × O&D pair". `p12_months_present = 0` is therefore silent about every
  *other* carrier on the same airport pair. Measured: **239 of the 303 qualifying rows (78.9%),
  and 25 of the 25 the page renders**, had a different carrier flying that pair inside the p12
  window. The page's own #1 row, `AS HNL–ITO`, ranks first while HA, UA and WN filed
  **1,790,949 seats** on that pair in the prior window — **2.1×** the subject's own trailing 12.
  `AS DEN–SAN` had **six** other operators and 1.83M seats, 8.7× its own; `AA FLL–LGA` four
  and 1.46M, 6.7×. This one is worth recording as a process finding, not just a data one: it was
  **introduced by the fix wave that corrected the "since 2015" claim** — "new service nobody
  flew last year" read as the *accurate* half of the old sentence and was carried over
  unexamined, so a wave fixing one false claim shipped another of the same class. Any sentence
  about a `mart_route_health` row names the carrier, or it is a claim about a route the query
  never made. All of it is stated on the page (`ReEntryNote`). *Cheap + fun.*
- **Route Death Watch** — risk score desc. *Follows once the score model's in.*
- **Time-machine diff** — "PDX, Jul 2019 vs Jul 2025." Added/dropped/upgauged side by side,
  table + diff map. *Most shareable artifact in the product.*

---

## Route Health score (v0 — deliberately dumb)

Per (op_airline_id, **undirected** route), trailing 12 months vs. prior 12 — `mart_route_health`,
see [../data/model.md](../data/model.md) for the SQL-level rules:

| Component | Signal | Scored? | Oriented so higher = healthier |
|---|---|---|---|
| `lf_delta` | Δ load factor | **yes**, 0.25 | as-is |
| `ln(gauge_t12 / gauge_p12)` | log Δ mean seats-per-departure | **yes**, 0.25 | as-is (a **downgauge is the warning sign**) |
| `ln(t12_departures_performed / p12_departures_performed)` | log Δ departures performed | **yes**, 0.25 | as-is |
| `completion_factor` (capped at 1.5) | departures_performed / departures_scheduled (trailing 12mo) | **yes**, 0.25 | as-is |
| `capacity_delta` | Δ total seats | **displayed only, not scored** | as-is |

`health_score` = **equal 0.25-weighted** z-score composite of the four scored components
above, each clamped to `±3` before summing, so `|health_score| ≤ 3.0` by construction. Equal
weights, not fitted — this is v0 and deliberately dumb; any other weighting would be an
invented number. **`capacity_delta` is excluded from the score, not merely down-weighted**: in
log space it is *exactly* the sum of the gauge and frequency axes above (`seats = departures ×
gauge`), so scoring it scores those two a second time — see
[../data/model.md § The four-axis composite](../data/model.md#the-four-axis-composite)
for the identity, the measured residual, and the before/after contribution table. It still
appears in the UI as a component, since the components (not the score) are the insight.
Windows are the latest 12 calendar months present (globally, not per-route) vs. the 12 before
that. Excludes carrier–route pairs below the departure floor: **30 departures *performed*** (not
scheduled) **per month flown** over the trailing 12 —
`t12_departures_performed >= 30 * t12_months_flown`, with `t12_months_flown > 0`. The rule is
declared once in `app/src/lib/floor.ts` and every `/watch` preset inherits it from the mart.

**A carrier–route pair with no prior-12mo data gets `NULL` deltas and a `NULL` score, never an
enormous "improvement."** It still appears as a row — that row is the Route Birth Tracker's
input. Measured over the full 2015–2026 window: 303 of the mart's 5,668 rows are new in exactly
this sense (`p12_months_present = 0`).

**Show the components in the UI, not just the score.** The components are the insight; the
score is a sort key. Label it plainly as a heuristic. Do not over-engineer this.

### `health_score` is `NULL` for three reasons — a row unrankable for lack of a filed schedule must not render as unhealthy

Measured over the full 2015–2026 window (`t12 = 2025-10..2026-09`, `p12 = 2024-10..2025-09`):
**388 of the mart's 5,668 rows** have `health_score IS NULL`, for three distinct reasons — which
**overlap by 15 rows, so never sum them.** Full SQL-level accounting:
[../data/model.md § Window rule, floor, and the NULL-prior-window trap](../data/model.md#window-rule-floor-and-the-null-prior-window-trap).

1. **No prior window — 303, the largest group.** This carrier filed nothing on this pair in the
   prior window (`p12_months_present = 0`) — a re-entry as often as a birth, per Route Birth
   Tracker above. Correctly has no deltas to show.
2. **Unmeasured prior window — 1.** This carrier did file on the pair in the prior window, but
   every filing was quarantined (or carried no seats or departures), so there is nothing to
   diff against. How many there are depends on which 24 months are current.
3. **Zero scheduled departures — 99.** `completion_factor` is
   undefined when `t12_departures_scheduled = 0`, which BTS allows for on-demand/
   charter-style operators that file real performed flights against no filed schedule at
   all. Unlike the other two, this row usually has known `lf_delta`, `gauge_delta`,
   `capacity_delta`, and `frequency_delta` — only `completion_factor` (and therefore the
   composite score) is unknown.

**UI requirement: a `NULL` `health_score` must never render as "unhealthy."** All three
groups are `NULL` for a data-availability reason, not a low-score reason — sorting or
filtering that silently treats `NULL` as the bottom of the range would misrepresent up to
303 rows (the largest of the three groups, "no prior window") as failing on
completion when the real story is "no schedule was ever filed to complete" or "this route
didn't exist yet." Render these rows with an explicit "insufficient data" state,
distinguishable from a genuinely low score, and — for the zero-scheduled-departures group —
still show the four known components even though the composite can't be computed.

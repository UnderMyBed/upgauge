# Data invariants

**Write these as tests FIRST.** They gate the pipeline.

Each rule carries the evidence that justifies it. That is deliberate — a rule without its
evidence gets re-litigated, or "simplified" by someone who doesn't know why it exists.
Measurements are from the phase-0 spike (2024-01 = 35,936 rows; full-year 2015 = 367,360
rows). See [sources.md](sources.md) for how they were obtained.

---

## Key on DOT IDs, never letter codes

T-100 ships `AIRLINE_ID` (DOT-assigned, stable across code / name / holding-company changes)
alongside two letter codes. Measured against the full 2,886-row Carrier Decode:

| Field | Distinct | Map to >1 `AIRLINE_ID` | |
|---|---|---|---|
| `CARRIER` | 1,825 | **135** | the raw IATA code — genuinely reused |
| `UNIQUE_CARRIER` | 1,776 | **0** | BTS disambiguates with suffixes (`2T (1)`, 119 of them) |

> ⚠️ **The direction is easy to invert, so state it explicitly:** `UNIQUE_CARRIER` is the
> *disambiguated* field. `CARRIER` is the one that collides.

So `UNIQUE_CARRIER` is safe as an identifier but poor for display (the suffix is ugly, and
can shift if BTS re-disambiguates), while `CARRIER` is fine for display but unusable as a key.
**`AIRLINE_ID` is the key; both codes are carried on `dim_carrier`.**

`CARRIER` also changes over time for a *single* airline — Horizon filed as `HOZ` until 1984
and `QX` since; SkyWest as `SEA` until 2002 and `OO` since. See the dimension caveat below.

Same story for airports: `ORIGIN_AIRPORT_ID` is identity, `ORIGIN_AIRPORT_SEQ_ID` is the
point-in-time key that changes when an airport's attributes change, and the 3-letter code is
neither.

**Join on IDs; display codes.** Over a 2015→present window with `VX`, `HA`, and reused
regional codes in play, this is the difference between a correct time series and a silently
merged one.

Confirmed present in 2015: `VX` → `AIRLINE_ID 21171`, `HA` → `19690`. No code mapped to
more than one ID *within* 2015 (expected — reuse happens across years). **A cross-year
reuse check is still owed** once the full window is ingested.

## Passenger filter: `AIRCRAFT_CONFIG IN (1, 3, 4)` — not `= 1`

Scheduled passenger service is `CLASS = 'F'`; dedicated scheduled all-cargo files as `G`.
But `CLASS` alone does not isolate passenger operations — `AIRCRAFT_CONFIG` does.

From the authoritative `L_AIRCRAFT_CONFIG` lookup:

| Code | Meaning | Carries passengers? |
|---|---|---|
| `0` | Not relevant | — |
| **`1`** | **Passenger configuration** | **yes** |
| `2` | Freight configuration | no |
| **`3`** | **Combined passenger + freight, main deck (combi)** | **yes** |
| **`4`** | **Seaplane** | **yes** |
| `9` | Expense capture, not attributed to a type | no — not real ops |

Measured, full-year 2015 — filtering to config `1` alone silently drops **7,326
passenger-carrying rows**:

```
CONFIG    rows    with pax
1      312,431     289,235
2       45,847         122
3        5,313       4,474   <- combi
4        3,769       2,852   <- seaplane
```

Seaplane service in Alaska is real scheduled passenger service and squarely in scope.

## 🔴 `CLASS` contains rollup codes — assert their absence

From `L_SERVICE_CLASS`:

| Code | Meaning |
|---|---|
| `A` / `C` / `E` | Scheduled First / Coach / Mixed passenger-cargo |
| **`F`** | **Scheduled Passenger/Cargo — the primary passenger class** |
| `G` | Scheduled All Cargo |
| **`K`** | **Scheduled Service = F + G — A ROLLUP** |
| `L` / `N` | Non-scheduled civilian / military passenger-cargo |
| `P` / `R` | Non-scheduled civilian / military all-cargo |
| `Q` | Non-scheduled other-than-charter |
| **`V`** | **Non-Scheduled = L+N+P+R — A ROLLUP** |
| **`Z`** | **All Service = K + V — A ROLLUP** |

Summing across service classes double-counts if a rollup code is present. This is a
*second* source of the double-count problem, distinct from the Segment/Market blending
everyone warns about.

Observed: 2015 contains only `F` (282,335), `G` (36,916), `L` (39,548), `P` (8,561);
2024-01 the same four. **No rollups in either sampled year — which is evidence the
assertion will hold, not a reason to skip it.** A rollup row appearing in some unsampled
year would silently double the affected route's capacity.

Watch `A`/`C`/`E` too: they are scheduled *passenger* classes. If a carrier files those
instead of `F`, a bare `CLASS = 'F'` filter drops real service.

## Operating-carrier keying

Regionals file under their own IDs. Key on the operating carrier — it is the grain and the
truth. Summing operators on a route does *not* double-count; each physical flight is filed
once, by whoever operated the metal. See [carrier-model.md](carrier-model.md).

## `mainline_group` rollup is owned or exclusive-contract only, and date-ranged

`map_mainline_group` may cover ONLY the rows listed in [carrier-model.md](carrier-model.md),
each with its own `effective_from`/`effective_to` and a `basis`: `owned` for a wholly-owned
subsidiary, `contract` for a regional in the months ALL its flying was for that one parent,
with a cited `source`. Transition months stay at the operating carrier. Never roll up shared
regionals (SkyWest/Republic) — that fabricates attribution T-100 can't support. The loader
refuses an unknown `basis` and an unsourced `contract` row.

**Test that the map has no overlapping ranges per `airline_id`, and that Hawaiian rolls up
from 2024-09 but *not* from 2024-08.** That single assertion catches the whole bug class.

The rollup is a display grouping; it must never collapse the operating-carrier +
aircraft-type grain of the fact tables.

## Do not blend Segment with Market data

The classic "double count" warning comes from mixing T-100 Segment with T-100 Market (or
DB1B), not from Segment itself. v0 uses Segment only — keep it that way.

## `seats = 0` needs BOTH the config and the departure check

Quarantine as a data error only when **`AIRCRAFT_CONFIG IN (1,3,4)` AND
`DEPARTURES_PERFORMED > 0`**.

Two separate exclusions, each learned from real data:

**Freighters.** On 2024-01, 3,833 rows have zero seats but **3,576 are genuine freighters
(`CONFIG != 1`)** and only 257 are candidates. A freighter with no seats is not an anomaly.

**"No service this month".** This one was found by running the rule against a full year.
Of 2015's 5,717 zero-seat passenger-config rows, **only 4 actually flew**:

```
zero-seat passenger-config rows : 5,717   (2.03% of kept rows)
  departures_performed >  0     :     4   <- flew but reported no seats = ANOMALY
  departures_performed == 0     : 5,713   <- no service filed = ORDINARY
true anomaly rate               : 0.001%
```

A row with zero departures, zero seats, and zero passengers is an empty filing that
contributes nothing to any aggregate. Flagging it reported a **2.03% quarantine rate
against a true rate of 0.001% — a 1,400× overstatement** of a number the UI presents as a
trust signal. The rule is worthless if it fires on ordinary data.

## Rows with no carrier identity

**158 rows in 2015 have every carrier field blank** — `UNIQUE_CARRIER`, `AIRLINE_ID`,
`UNIQUE_CARRIER_NAME`, `UNIQUE_CARRIER_ENTITY`, `REGION`, `CARRIER_NAME`,
`CARRIER_GROUP_NEW` — while still reporting real traffic (158 departures performed, 119
with passengers aboard). They cannot be keyed on the operating carrier, which is the grain
of the entire product.

**Those 158 are not quarantined.** All are `CLASS = 'L'` (non-scheduled charter) and none is in
scheduled passenger service, so the service filter removes them before quarantine applies.

> ⚠️ **`missing_carrier` is NOT purely defensive — it fires 51 times over 2015–2026:** 27 rows
> in 2018, 24 in 2022, 0 in every other year (per-year table under "Quarantine is a feature"
> below). Those 51 are quarantined and excluded from aggregates, exactly as designed. Do not
> describe this rule as one that never fires.

Two tests hold the line: one asserts no carrier-less rows reach the 2015 extract, and one
constructs such a row and proves it would be caught. **The first is scoped to 2015 — which
genuinely still has zero — so never read it as a claim about the full window.**

`missing_carrier` outranks every other reason — an unattributable row is unattributable
regardless of what else is wrong with it.

## `load_factor > 1.0` → quarantine, never clamp

Quarantine as a filing error. **Do not silently clamp.**

Measured 2024-01: only **5 rows** of 32,103 with `seats > 0` exceed 1.0, and none exceed
1.5. Quarantining is nearly free, so there is no efficiency argument for clamping.

## Zero-padded codes stay strings

| Field | Example values |
|---|---|
| `AIRCRAFT_TYPE` | `026`, `033`, `035`, `079` |
| `UNIQUE_CARRIER_ENTITY` | `01100`, `01126` |
| `ORIGIN_STATE_FIPS` / `DEST_STATE_FIPS` | `01`, `02`, `04` |

Coercing `AIRCRAFT_TYPE` to int turns `079` into `79` and breaks the `dim_aircraft_type`
join — *silently*, because codes without leading zeros still match.

## Route identity

Store both directional (`PDX→AUS`) and undirected (`AUS-PDX`) keys. The undirected key is
the two airport IDs sorted, so it is stable regardless of filing order.

**A route filter must not become `origin IN (a,b) AND dest IN (a,b)`.** That form also
matches same-airport filings (`a→a`, `b→b`), and those are not a curiosity: **14,213 of them
exist across 536 airports** — full window (2015-01 → 2026-09), *including* quarantined rows,
which is the right pair of qualifiers here because a filter matches a row whether or not that
row's measures are counted. See the table below for the other three answers. Measured on
JFK–LAX over 2025-05 → 2026-04:

| Filter | Rows | Seats |
|---|---|---|
| `origin IN (JFK,LAX) AND dest IN (JFK,LAX)` | 297 | 3,474,715 |
| The actual undirected route (`least`/`greatest` on the airport-id pair) | 264 | **3,455,820** |

The gap — 33 same-airport rows (2 JFK→JFK, 31 LAX→LAX) — inflates this one route by **18,895
seats** under a `DATA AS OF` badge. The composite-dimension filter built by
`app/src/lib/pivot/render.ts` and `pipeline/pivot.py` (in lockstep — `sql/03_queries/
pivot_route.sql` itself carries only the `{{FILTERS}}` token these two renderers fill in,
not the filter logic) instead binds `least(route_key_low, route_key_high) = $lo AND
greatest(...) = $hi` per requested route, which cannot match a same-airport row.

**Those same-airport rows are excluded from route identity, and they are NOT excluded from
`fct_segment_month`.** The distinction only becomes load-bearing when a page asks about an
airport rather than about a route (`/airport/<code>`), where the query is
`origin_airport_id = X OR dest_airport_id = X` and a same-airport filing satisfies **both**
halves.

**Every count of these rows must name its window AND whether quarantined rows are in it.**
There are four true answers and they differ by more than 4x, so an unlabelled one is not evidence —
it is a number the next milestone will pin an acceptance criterion to. Measured against
`upgauge.duckdb` at `DATA AS OF 2026-09`:

| Window | Quarantined | Rows | Airports | Seats |
|---|---|---|---|---|
| trailing 12 (2025-10 → 2026-09) | excluded | 3,275 | 360 | 601,515 |
| trailing 12 (2025-10 → 2026-09) | **included** | **3,281** | **360** | **601,515** |
| full window (2015-01 → 2026-09) | excluded | 14,169 | 536 | 2,151,869 |
| full window (2015-01 → 2026-09) | **included** | **14,213** | **536** | **2,152,100** |

The bolded rows are the ones quoted elsewhere in this repo, because the question everywhere else
is *which rows a filter matches* — quarantine changes what a row **contributes**, never whether
it is **matched**. Quoting the trailing-12 excluding-quarantined triple (3,275 / 360 /
601,515) and labelling it only "in-window" is how one claim comes to have two spellings.

At SEA the trailing-12 overlap is 15 rows carrying 11,805 seats and 159 departures, enough to
move its seat total from 53,453,605 to 53,465,410 if the two halves are simply added.
**`endpoint_airport_id` is a first-class filter for exactly this** (`filter_mode = 'either'`,
`app/src/lib/pivot/render.ts` / `pipeline/pivot.py`), compiling to `origin = X OR dest = X`, so
`/airport` runs ONE pivot per grain (`app/src/app/airport/[code]/endpoints.ts`): SQL's own
`GROUP BY` counts a same-airport row once, without a separate overlap query or an arithmetic
identity applied after the fact. The alternative — `origin + dest − (origin ∧ dest)`, the third
term its own pivot — is what a pivot vocabulary without that filter forces. A claim that a
segment with one airport at both ends "does not exist" is true of route identity above and
false here.

**A count of an airport's distinct destinations includes the airport itself unless it is
explicitly excluded, and the two answers are both defensible — so an unlabelled one is not
evidence.** This is the same-airport rows above surfacing as an off-by-one in a *count* rather
than in a sum. Measured over the trailing 12 (2025-10 → 2026-09), quarantined rows excluded:

| Airport | Distinct far-endpoints | Excluding the airport itself | Its own same-airport rows |
|---|---:|---:|---|
| SEA | 146 | **145** | 15 rows / 11,805 seats |
| ORD | 273 | **272** | 53 rows / 83,840 seats |

The bolded column is what `endpoints.ts` commits for SEA (145) and what a map of the airport's
network can draw, since a same-airport filing has no second endpoint to draw an arc *to*: its
great circle has zero length. The unbolded column is what the naive `count(distinct
far_endpoint)` returns.

**A fixture built on an airport with no same-airport rows cannot catch this** — but 360 of the
1,054 fact-present airports have at least one in the trailing 12 window (the `360` in the table
above), so the population that can catch it is a third of all airports, not a curiosity. SEA and
ORD are both in it.

**Route storage order (by airport ID) and the alphabetical order a person would type
disagree for 216 of 22,947 routes (0.94%, excluding the 536 same-airport "routes" just
above, which are not routes)** — e.g. `HPN` (12197) and `BNH` (16954): id order is
`HPN-BNH`, but the alphabetical form — used as `/route/<pair>`'s canonical URL — is `BNH-HPN`.
`/route/<pair>` (`app/src/lib/routePair.ts`) computes both explicitly rather than assuming one
predicts the other: the URL is alphabetical (predictable from the two codes alone, no database
lookup needed), the query filter is by ID (matching `route_key_low`/`route_key_high`).
Conflating them would query the wrong route for that 0.94%, or mint a URL nobody would type.

## `fct_route_month` must carry `year`/`quarter`/`month` as GROUP BY keys, not `any_value()`

`any_value()` output is opaque to DuckDB's optimizer: a `WHERE year = 2017` on top of the
view cannot be pushed down through an `any_value(year)` aggregate into
`fct_segment_month`'s Hive-partitioned scan, so every partition file gets opened and
filtered by content instead of pruned by name — silently, since the row count and every
other result is identical either way.

**Measured against the real 2015–2017 warehouse** (`EXPLAIN ANALYZE`, DuckDB 1.5.5),
`SELECT count(*) FROM fct_route_month WHERE year = 2017`:

```
                        any_value(year)     year as GROUP BY key
Total Files Read              3                      1
Scanning Files                (not reported)         1/3
File Filters                  (none)                 (year = 2017)
```

The fix is moving `year`, `quarter`, `month` out of `any_value()` and into
both the `SELECT` list and the `GROUP BY` — each is a pure function of `year_month` (0 of
494,508 route-month groups — distinct `(year_month, op_airline_id, origin_airport_id,
dest_airport_id)` combos, not the 36 distinct `year_month` values themselves — have more
than one distinct value of any of the three), so the
grain is unchanged: `fct_route_month` stayed 494,508 rows and `mart_route_health` stayed
7,336 rows before and after. Guarded structurally (not by a runtime EXPLAIN assertion,
which is brittle — see the `hive_partitioning` pruning pair in
[`pipeline/tests/test_marts.py`](../../pipeline/tests/test_marts.py)) by
`pipeline/tests/test_route_month.py::test_fct_route_month_carries_year_quarter_month_as_group_by_keys_not_any_value`,
which pins the compiled view SQL rather than the fixture's own I/O — the committed CI
fixture has only one fact year, so there is nothing in it to prune.

## City market ids are constant within the route-month grain

`fct_route_month` collapses `fct_segment_month`'s `origin_city_market_id` /
`dest_city_market_id` with `any_value()` — safe ONLY if they don't vary within
`(year_month, op_airline_id, origin_airport_id, dest_airport_id)`. Unlike `year` / `quarter`
/ `month` / `route_key_low` / `route_key_high` (each a pure function of columns the grain
already fixes), city market ids are copied per filed row from `raw.ORIGIN_CITY_MARKET_ID` /
`raw.DEST_CITY_MARKET_ID` — a data assumption, not a structural guarantee, since an airport
genuinely can be reassigned between city markets over time.

**Measured over the full 2015–2026 window** (1,941,574 non-quarantined
`(year_month, op_airline_id, origin_airport_id, dest_airport_id)` route-months):

```
route_months                    1,941,574
groups w/ >1 origin_city_market_id      0
groups w/ >1 dest_city_market_id        0
```

Zero groups vary in either direction. **The sibling `distance` measurement did NOT hold up the
same way** — it found real variance once measured over the full window
([model.md](model.md#distance-is-not-additive)) — so treat this one as a measured fact about the
current window, not a structural guarantee. `any_value()` is kept, backed by a test
(`pipeline/tests/test_route_month.py::test_city_market_ids_are_constant_within_the_route_month_grain`)
that asserts the constancy on every build rather than assuming it silently — a future
violation (e.g. a genuine mid-month market reassignment) surfaces as a failing test instead
of an arbitrarily-picked value with no signal.

## Amended filings: latest `download_date` wins

BTS accepts amended filings and silently overwrites. Stamp every ingest with a
`download_date` and **keep every download**.

> ⚠️ **What must be retained is the RAW download, not the Parquet partition.** Parquet is a
> derived artifact and is freely rebuilt; the raw zip cannot be regenerated. `data/raw/` is
> therefore **append-only**: filenames carry the download date
> (`t100d_segment_us_2015_20260729.zip`), so a re-fetch adds a file rather than destroying the
> one that produced already-published numbers.
>
> This is not a wording nit — a `--force` that overwrites `data/raw/` in place leaves the
> resolution rule below with nothing to resolve between.

**A re-fetch that changes nothing is never written.** `make ingest` force-refetches the current
year, the previous year and all three support tables on every run, so without this the tree grew
by five zips per run whether or not BTS had published anything. Measured on the real `data/raw/`
after two consecutive publisher days: **all five** of the 2026-08-08 downloads were identical in
CSV content to their 2026-08-07 counterparts — **20.3 MB of a 162.4 MB tree, accrued in one
day**, tracking to roughly 20–28 MB per published month (240–340 MB/year) against a 2 GB
per-asset ceiling on the `raw-*.tar.zst` release. The daily publisher *and* the nightly
`verify.yml` each download and re-pack that asset, so the cost arrives long before the ceiling
does.

`pipeline.fetch._unchanged` compares the incoming body against `latest_raw()` and skips the
**write** — the request still happens, since only BTS can say whether anything changed. Growth
is now proportional to actual revisions rather than to run count.

> **The digest is over the extracted data CSV, never the zip.** Measured on
> `aircraft_types_2026080{7,8}.zip`: identical member CRCs (`c78623da`, `598b52b0`) and identical
> sizes, but entry mtimes of `2026-08-08 01:18:58` against `22:18:04` — BTS regenerates the
> archive per request, so the zip bytes differ every single time while the data does not. A
> `sha256(body)` dedupe would report every re-download as new, forever. `Documentation.csv` is
> excluded for the same reason: it ships in every zip and a docs-only edit would read as a data
> change.

This **strengthens** the append-only rule rather than qualifying it. Nothing is overwritten and
nothing is deleted; a redundant download is simply never created, so the file that produced
already-published numbers stays exactly where it is. When content genuinely changes, the new
file is appended as before and `latest_raw()` resolves to it — proven by mutant: forcing
`_unchanged` to always return `True` reddens the "amended filing appends" tests in both
`test_fetch_dedupe.py` and `test_lookups.py`. An existing file that cannot be read is treated as
"no comparison available" and the new download is written; a malformed **new** body still raises,
because writing it would poison the tree.

**Resolution rule: latest `download_date` wins per `(year_month, grain key)`; prior
partitions are audit-only and never feed a mart.** Without this the marts are
non-deterministic across rebuilds, which breaks the reproducibility guarantee.

## Builds are byte-reproducible

`make verify` builds the whole warehouse twice from identical raw inputs and compares every
artifact by sha256.

> **DuckDB's parallel Parquet writer is not byte-stable.** At the default 12 threads, two
> runs over the same 282k-row input produced files differing by a few hundred bytes — and
> *intermittently*: `SAME, DIFFER, DIFFER` across three identical runs. Row content was always
> identical; only the encoding drifted. All Parquet writes therefore go through a connection
> pinned to `threads = 1`. Measured cost: 1.07 s vs 0.41 s per year, ~8 s across the window,
> on a job that runs monthly.
>
> A small fixture cannot catch this — repeating a handful of rows keeps cardinality low enough
> that the encoder stays deterministic no matter the threading. The regression test uses a
> real extract and repeats the comparison four times, because one comparison passes by luck.

> **The `.duckdb` catalog file itself is also not byte-stable.** A 200,000-row
> `CREATE TABLE ... AS SELECT` with `threads = 1`, built three times in a row (`a.duckdb`,
> `b.duckdb`, `c.duckdb`) from identical logic, produced three different sha256 digests every
> time:
>
> ```
> a.duckdb  908505c5ccd19fb50dba3eac2efed7fe0ff60c86101111322cd619d0e9418654
> b.duckdb  3636e3f666cdcc2f8a5803183472cd5bce4e1b2b910314b03037a6de5def641e
> c.duckdb  cc06f9e9df1a84ff329367c44cd1fe0296bc0640e78001e3b4c19dbf211ac2eb
> ```
>
> The whole script was run three separate times (nine builds total, to rule out the kind of
> intermittent SAME/DIFFER/DIFFER seen on the Parquet writer above) — **all three invocations
> produced these exact same three digests, in the same a/b/c positions.** So this is not
> flakiness: it is deterministic, reproducible byte-*instability* between files built from
> identical content within the same process. Cause not further isolated (suspect a
> per-connection creation counter or similar metadata in the DuckDB storage header); not needed
> to act on the finding.
>
> **Consequence: `make verify`'s gate must never sha256 the `.duckdb` file itself.** The gate has to be content-based — compare query results / table checksums issued
> against the built catalog, the same way the Parquet gate compares row content rather than
> raw bytes.
>
> `pipeline.marts.verify_database` (`make verify`'s third gate) is why this instability does not
> matter: it never touches the `.duckdb` file's bytes. It builds the database twice and, for
> every catalog object, exports it through
> `COPY (SELECT * FROM <object>) TO ... (FORMAT PARQUET)` on a connection pinned to
> `SET threads TO 1` — the same setting that makes the Parquet writer above byte-stable —
> then sha256s that export and compares across the two builds. The catalog file's own
> non-determinism is real and permanent, but it is invisible to the gate because the gate
> never looks at the catalog file's bytes, only at what querying each object produces. The
> object count lives in [../architecture/pipeline.md](../architecture/pipeline.md#reproducibility).

## Column count assertion

The trailing-comma / `EMPTYFIELD` phantom column **does not occur** in what BTS serves
today (verified 2026-07). Don't write the workaround; **do** assert the column count is 45
so a reappearance fails the build rather than shifting every field silently.

---

## Quarantine is a feature

Quarantined rows are **excluded from aggregates but surfaced in the UI** with a count and
reason. Showing the dirt is a trust feature.

Reasons, in precedence order:

| Reason | Fires when |
|---|---|
| `missing_carrier` | no `AIRLINE_ID` |
| `zero_seats` | passenger config, departures performed, no seats |
| `load_factor_gt_1` | `passengers > seats` |

> ⚠️ **A single year's quarantine rate must never stand in for the window's.** Quote the
> per-year table or the full-window total, never one year's number — the rate spans a ~20×
> range. Measured over the full **2015–2026** window (`fct_segment_month`, `upgauge.duckdb`),
> per year:
>
> | Year | Rows | Quarantined | Rate |
> |---|---:|---:|---:|
> | 2015 | 282,036 | 16 | 0.0057% |
> | 2016 | 291,339 | 32 | 0.0110% |
> | 2017 | 278,825 | 49 | 0.0176% |
> | 2018 | 284,357 | 94 | 0.0331% |
> | 2019 | 300,821 | 61 | 0.0203% |
> | 2020 | 211,478 | 241 | **0.1140%** |
> | 2021 | 271,967 | 155 | 0.0570% |
> | 2022 | 298,636 | 157 | 0.0526% |
> | 2023 | 320,961 | 165 | 0.0514% |
> | 2024 | 341,577 | 133 | 0.0389% |
> | 2025 | 358,874 | 146 | 0.0407% |
> | 2026 | 270,579 | 132 | 0.0488% (partial year — BTS lags a few months, see [pipeline.md](../architecture/pipeline.md)) |
> | **Total** | **3,511,450** | **1,381** | **0.0393%** |
>
> The rate ranges from **0.0057% (2015) to 0.1140% (2020)**. **2020 alone exceeds the 0.1%
> ceiling** that
> `pipeline/tests/test_invariants_against_real_data.py::test_quarantine_stays_rare_on_real_data`
> enforces — and that test reads **only the 2015 extract**
> (`latest_raw(RAW_DIR, T100D_SEGMENT_US, 2015)`), so it never exercises 2020 and stays green
> regardless. **That is a live scoping gap in the test, not a resolved one.**
>
> **2020's elevated rate is COVID, not a data defect**: mass route suspension and collapsed load
> factors produce more `zero_seats` and `load_factor_gt_1` filings, and the reason mix shows
> exactly that shift — `zero_seats` 1,133, `load_factor_gt_1` 197, `missing_carrier` 51 over the
> full window. On `missing_carrier`'s 51, see "Rows with no carrier identity" above, which owns
> that rule.

### A wholly-quarantined group sums to NULL, and NULL is not zero

Every measure in `meta_pivot_measures` is `SUM(x) FILTER (WHERE NOT is_quarantined)`, and a SUM
over zero passing rows returns **NULL, not 0**. So a group whose every filing was quarantined
arrives at the consumer with NULL measures, meaning *"nothing filed here can be trusted"* — never
*"nothing flew"*.

**`COALESCE(…, 0)` in SQL and `?? 0` in TS are the same defect.**
`sql/02_marts/100_fct_route_month.sql` forbids the first in as many words; the second is the one
that ships, because it looks like ordinary defensive coding. A real 0 (the pair filed, and
genuinely carried nothing) and an untrustworthy 0 must stay distinguishable, and a consumer that
collapses them turns an absence of evidence into a positive claim.

**The claim is not merely unsupported — it is contradicted.** Measured against
`upgauge.duckdb` at `max(year_month) = 2026-09`, over the trailing 12 (`2025-10 … 2026-09`) at
route grain:

| | |
|---|---:|
| distinct undirected route pairs in the window | 10,994 |
| pairs whose `seats` sum is NULL | **15** |
| of those, NULL in **all three** of seats / passengers / departures | **15** |
| of those, **partially** NULL | **0** |
| of those, same-airport | 0 |

`AET–AIN` · `AET–OTZ` · `AET–RLU` · `AIN–LNI` · `ARC–CIK` · `ARC–CXF` · `ATK–BTT` · `BFI–RDM` ·
`BTI–VEE` · `CIK–SCC` · `DCK–HUS` · `ESD–RNT` · `KBC–WBQ` · `NUI–PIZ` · `OBU–TAL`

Every one of the 15 **performed at least one departure. They flew.** So a consumer rendering these
as "0 departures" is not describing an unknown; it is stating the opposite of what the filing says.
14 were quarantined `zero_seats` — a passenger aircraft that flew and filed a seat count of zero.
The fifteenth, `ESD–RNT`, is `load_factor_gt_1`: 10 passengers on 9 filed seats, so there "0 seats"
contradicts the filing too. **Neither the carrier nor the reason is a constant of the class.** 13 of
the 15 are `8V` (Wright Air Service), `BFI–RDM` is `X4` (Air Excursions) and `ESD–RNT` is `M5`
(Kenmore Air Harbor); across the full window `zero_seats` quarantines span `EM`, `3M`, `SEB`, `AA`,
`5V` and others.

**Zero partially-NULL groups is what lets a consumer assert one-null-means-all-null.** The three
measures carry the identical FILTER, so they go NULL together or not at all. That is an assertion
in the consumers, not an assumption: if the FILTER is ever dropped from one measure and not the
others, the mismatch surfaces as a stack trace instead of a silently wrong figure on a drawn arc.

**A same-airport filing is not a route pair, whatever its quarantine state**, so it belongs to
neither the drawable set nor the quarantined count. Eight airports in the window carry both
kinds — a wholly-quarantined route pair AND a same-airport filing of their own (`ATK`, `BFI`,
`BTT`, `NUI`, `OTZ`, `RDM`, `SCC`, `VEE` — `VEE` carries `BTI–VEE` and `VEE–VEE`) — and each is a
fixture that can tell the two branch orders apart: it must report 1, not 2.

**The count is window-scoped, never a constant.** The same measurement over calendar 2025
gives **13** and over calendar 2024 gives **11** — so `/airport/<code>?y=<year>` has its own answer,
and any test pinning a count must pin its window too.

**Ordering makes these the first casualty of a `LIMIT`.** `pivot_route.sql` sorts `seats DESC`,
and DuckDB places NULLs **last** under `DESC` — so a wholly-quarantined pair is the first row a
truncation drops, and a count taken from a truncated result under-reports. Nowhere near it today:
the worst affected airport is `RDM` at 29 route pairs against `AIRPORT_NETWORK_LIMIT` of 1,000.

**Where this is enforced.** `app/src/lib/map/airportNetwork.ts` (`classifyRouteRows`, the hub map
behind `/airport`), `app/src/lib/map/carrierTypeNetwork.ts` (`drawableRoutes`, the point-to-point
maps) and `app/src/lib/map/carrierDiff.ts` all classify rather than coerce, and surface the
excluded pairs with a count and a reason — the same "excluded from aggregates but surfaced in the
UI" rule this section opens with. On the maps that count is `quarantinedRoutes`, stated in the
map's accessible name and in visible text beneath it.

**These pairs reach real pages.** They touch **25** airport pages over the trailing 12, and for
**LNI** the quarantined pair is the airport's *entire* window — so dropping it without a disclosure
leaves nothing on the page saying anything was filed in it. Over the full window, four airports —
`A18`, `DJN`, `OQZ` and `POB` — resolve at all **only** because quarantined rows are counted, which `app/src/lib/sitemap.ts` relies on and `sitemap.test.ts` pins.

**At segment grain, and stated at the grain the page RENDERS.** `/airport/<code>`'s endpoints
table queries (carrier × origin × dest) and folds it to one row per operating carrier, so the
group count and the rendered-row count are different figures and only the second describes what a
visitor sees. Measured over the trailing 12 (`2025-10 … 2026-09`):

| | |
|---|---:|
| wholly-quarantined (carrier × origin × dest) **groups** | **25** |
| of those, **partially** NULL | **0** |
| airport pages carrying at least one such **group** | 35 |
| **rendered carrier rows** whose every group is quarantined | **1** |
| **pages showing one** — `LNI` | **1** |
| **pages whose entire stat strip is unknowable** — `LNI` | **1** |

**Quote the grain with the number.** On 34 of the 35 pages the quarantined group folds into a
carrier that also flew real traffic, where a NULL contributes nothing and the figure shown is
honest. The group count and the rendered-row count are different measurements of this defect, and
only the second describes what a visitor sees.

**That one page is not the whole footprint; 303 pages are.** The table above scopes to pages
holding a quarantined group, but `airportTotals` folds from a `null` seed, so an airport with *no rows at
all* in the window reports its sums as unknowable rather than as zero. **302** of the 1,054
fact-present airports are in that state (`/airport/05A` is one). They render the same `—` for a
different reason — nothing was filed, rather than nothing filed can be trusted — and both are the
`—` this section requires, since a month with no row is neither "nobody flew" nor "0 seats flew".
`AirportEmptyState` names which of the two a given page is in, and the page's foot claims an
exclusion only where there was one. **The two absences must stay separable in code, not only in
copy:** a consumer keying on "the sum is null" alone answers the wrong one of them, and answers it
on the 302 rather than the 1. Every surface that renders an absence therefore tests both — the
foot, the card's sixth stat, the stat strip. `page.test.tsx` pins the rendering of both; the 302 is
a measurement stated here, not a gated figure.

**The fold is where the coercion hides, and `?? 0` is only half of it.** JS `+` coerces null to
zero on its own: `null + 5` is `5` and `[null].reduce((a, b) => a + b, 0)` is `0`. Deleting the
`??` from the mapper while leaving the fold on `+` reinstates the defect exactly, and a test over
the mapper's output stays green while the page still reads *0 seats*. The fold takes **SUM()
semantics** — a NULL contributes nothing; the sum of no known values is NULL — mirroring the
aggregate the values came from. NULL-poisoning (one bad group blanks the carrier) is the opposite
error and would erase the 34 honest pages above.

**`departures_performed` on the population behind these 25 groups** — the 26 quarantined rows
they contain, not all quarantined rows in the window — runs **1 to 2**, 23 of the 26 at 1. **They
flew.** 21 are `zero_seats` with a filed seat count of exactly 0; the other 5 are
`load_factor_gt_1`, which filed real seats. Across *every* quarantined segment row in the same
window the distinct set is wider (`1,2,3,4,6,10,11,18,313,314`), so a figure quoted here must name
which population it measured.

**Where the arithmetic lives.** `app/src/lib/nullSum.ts` — `addSum` (SUM semantics), `ratio` (null
rather than `NaN`, and null for a zero denominator) and `numOrNull` (absence tested *before* the
conversion, since `Number(null)` is 0), plus `sumColumn`, which folds a raw pivot column through
all three from a **`null` seed**. It is the arithmetic half of `lib/format.ts`'s opening rule and
is shared by **both** totals definitions: `lib/entityFacts.ts`'s `sumTotals` for `/route`,
`/carrier` and `/aircraft`, and `app/src/app/airport/[code]/endpoints.ts` for the either-endpoint
page, which adds `bySeatsDesc` (NULLS LAST, matching DuckDB's own `DESC`) and passes
`quarantine_reasons` through by hand because it rebuilds its rows in TypeScript rather than handing
`DataTable` a raw pivot row. The cell renders `—` through `lib/format.ts`; the reason-code gutter
carries the `Q` glyph **with the reason string**. Issues #118 and #121.

**Outside `/airport` the reachable footprint is 15 pages, and in this window all of them are
routes.** The **15** pairs listed above have no un-quarantined filing in the trailing 12, and every
one is a reachable page — none is same-airport this window. `app/src/lib/routePair.ts` still 404s a
same-airport slug before any lookup, consistent with the § Route identity rule that a same-airport
filing is not a route — there is simply no such pair in this window's wholly-quarantined set to
exercise it.

**Re-derive at every grain the fold serves, not only the one an issue happened to measure.** A
footprint measured at one grain is not the footprint. At aircraft grain and at carrier grain there
are **none** in this window, and the two zeroes are not equally durable: BTS `201`
(`/aircraft/TRISLNDR`) and `489` (`/aircraft/SHORT360`) have never had an un-quarantined filing —
F4 filed both in 2025-08, with **5** and **27** performed departures against a seat count of exactly
0 — so one more such filing from either puts an aircraft page back in this state. Until then
`/aircraft` and `/carrier` reach the quarantined branch on no page that exists: it is the same
shared branch the other two carry. `/aircraft`'s is pinned by constructed rows; `/carrier`'s wiring
is pinned by a spy on the call rather than by a fixture, because a fallback-only surface makes the
call site deletable-green.

**A live subject keeps this shape only while its filing sits inside the trailing 12, so on the
three surfaces converted so far the RENDERING rules are pinned with CONSTRUCTED rows, not with
whichever page has the shape today.** A refresh walks the last filing out of the window, and a fixture pinned to it then passes
against the very bug it guards without going red at the moment it stops testing anything.
`app/src/lib/syntheticPivot.fixture.ts` substitutes a pivot's ROWS and nothing else: the subject,
the column list, the id resolution and every consumer below `runPivot` stay real, so
absence-not-zero, the disclosure and the withheld legend groups are asserted on a window no
refresh can move. It is used by `/airport` (`app/src/app/airport/[code]/page.test.tsx`),
`/aircraft` (its `page.test.tsx` and `opengraph-image.test.tsx`) and `/carrier`'s carrier×type
network (`app/src/app/carrier/[code]/page.test.tsx`), and nowhere else.

**The rest of this rule is still dataset-pinned, and each pin reddens for its own reason —
triage the WINDOW before the rule.** Constructed rows cover rendering on those three surfaces
only; they do not cover route grain, and they cover no query.

- `app/src/lib/map/carrierTypeNetwork.test.ts` is the PRODUCER half: `fetchCarrierTypeNetwork(F4,
  "489", …)` over a view whose every pair is wholly quarantined. Its window is the fixed literal
  `2025-06`..`2026-05`, so an `asOf` advance leaves it alone — it reddens when BTS revises those
  months, or when the dataset stops covering them.
- `app/src/app/route/[pair]/page.test.tsx` pins a RENDERING rule — the `AET–AIN` strip and foot —
  on a live subject, because route grain is not one of the three converted surfaces. That row
  leaves the trailing 12 at asOf 2027-03.
- `app/smoke.sh` is the served-build half, which proves a real page reaches the code path at all:
  `/route/AET-AIN` expires at asOf 2027-03, `/route/DCK-HUS`'s two-row count at asOf 2027-07 and
  `/airport/LNI` at asOf 2027-08. Each block states its own expiry beside its needles.

**The SQL half is proven only against live rows.** That a wholly-quarantined group's every
`SUM(...) FILTER` arrives NULL is asserted by the producer test and the served-build blocks, never
by a constructed row — constructing the rows is what removes the query from the test. Both remaining
proofs fail loudly rather than silently, which is the split this mechanism intends: constructed rows
for the rendering, real rows for the query.

**Every wholly-quarantined page is contradicted by its own filing, not merely unstated.** Each of
the 15 route pages, and `/airport/LNI`, holds departures that were *performed*, so a strip reading
"0 departures" asserts the opposite of what BTS filed. **Never a
zero, on any of the six surfaces — but the treatment is not one treatment.** Stat strip, table
cell and card render the em dash through `lib/format.ts`; the map omits the arc and counts it; the
chart **breaks the area** where a whole month is unstateable, because a gap is what an
unstateable month is on a time axis and a dash has no place to go there — and **draws the cell at
zero inside a month it can still draw**, disclosed in words instead. **Not because holing one band
is impossible** — measured through the real `Plot.areaY` pipeline, omitting one band's datum leaves
19 emitted paths with 18 byte-identical and moves only the holed band's own, so neighbours are
untouched. It is because omission collapses that band's own path from six points to four, a
straight edge interpolating across the gap, which is the same invention the whole-month treatment
refuses; and because holing it honestly needs a per-**band** run map where this codebase tracks one
per **axis**. An engineering cost not spent, with its consequence named. The foot states the cause. **Name the treatment per surface** — "the
em dash everywhere" is how a sweep declares a surface fixed that never was.

**The chart coerced the same NULL, one surface over, and needed a different answer.** `sumTotals`
and the stat strip were the first half of #121; `fetchAircraftMix` applied the identical `?? 0`,
so a `(month, band)` cell whose every filing was quarantined was drawn as a zero-height band —
"this type flew nothing that month". Measured over every subject with at least two filed
months, same-airport pairs included: **806** such cells across **308** route pairs, **56** cells / 8
carriers, **63** cells / 11 aircraft types.

**A stacked area's y is cumulative, so the two shapes of that defect take different treatments,
and the split is measured rather than assumed.** A month with **no** stateable cell has no height
anywhere and breaks the runs exactly as an unfiled month does — **359** such months, carrying zero
stateable seats, so breaking them erases nothing. A month with **some** stateable cells and a
quarantined filing is still drawn, because dropping it would erase what can be stated: **702** such
months hold **14,704,916** stateable seats, the largest (`LAS–LAX` 2019-03) **321,837** across 12
cells with one filing left out. It is disclosed as *understated* instead. The shortfall is not
bounded near zero — 151 of the 930 filings left out are `load_factor_gt_1` carrying 112,550 filed
seats, not `zero_seats`. **A NULL cell is not the test for such a month**: a quarantined filing
beside a clean one of the same band leaves the cell non-NULL, which is the case in 279 of the 702,
so the count reads the pivot's `quarantined_rows`.
`docs/design/system.md` § Charts carries the exact wording each cause gets; the rule is that the
gap count never absorbs the quarantine count, because "N months with no filings" is false of a
month that was filed.

**Downstream of the same rows: the crossover annotation refuses rather than ranks.** A year holding
a type whose seats cannot be stated has no leader — "B overtakes A" is a claim about which type was
biggest, and an unknown rival cannot be shown to have lost. **State the grain**: the refusal is at
year × type — a type's WHOLE-YEAR total must be unstateable — which fires on **221 pairs across
285 pair-years** of 23,483, and changes the annotation on **18** of them (6 lose it, 12
move year or direction). The cell-grain figure two paragraphs up (806 cells / 308 pairs) answers a
different question and is not this one.

**One state is admitted because the producer can return it, not because a page shows it.**
`SegmentMapInput.sameAirportSeats` takes `number | null`, where null means a same-airport pair is
being withheld from the arcs by an amount that cannot be summed. `carrierDiff.ts` reached it with
`?? 0`, conflating that with the `LEFT JOIN` missing (the category has no same-airport pair, where
0 is honest); `map_carrier_diff.sql` now emits a pair COUNT so the two are separable.
**This is latent, not live, and the two are one measurement apart.** The wholly-quarantined
same-airport *pair* is real (`5V`'s FAI–FAI in the trailing 12, `2NQ`'s STT–STT in the prior 12),
but a panel folds every same-airport pair in its category together and every such fold contains at
least one stateable pair — measured across all **114** carriers with route-month rows, **zero**
panels return NULL. No page renders the wrong sentence today. The coercion was removed anyway: `sql/02_marts/100_fct_route_month.sql:62` states the rule in its own
comment — *"do NOT wrap these in COALESCE(..., 0)"* — and a latent conflation is one refresh from
being a live one.

**The wider branch is the empty one, and the two absences must stay separable.** `sumColumn`'s
`null` seed means an entity that is fact-present but filed **nothing** inside the window reports its
sums as unknowable rather than as zero. **State the grain with the figure, because these three are
counted at two of them.** At warehouse grain: **12,489** route pairs, **46** `airline_id`s and
**43** BTS aircraft codes. At PAGE grain — which is what "renders an absence" means — they are
**12,313**, **46** and **42**: 176 of the stale pairs are same-airport and 404 before any lookup,
none of the 46 stale `airline_id`s lacks a `dim_carrier` row, and `CE-180` resolves to two
fact-present airframes and 404s as ambiguous. This is the same warehouse-grain-versus-page-grain split the
wholly-quarantined set draws above, one level up. Against the 302 airports
`airportTotals` has answered that way since #118. (Those three, like
the 302, are measurements stated here, not gated figures; only the route count is generated.) They
render the same `—` for a different reason — nothing was filed, rather than nothing filed can be
trusted — and both are the `—` this section requires. **A consumer keying on "the sum is null" alone
answers the wrong one of them, and answers it on the 12,489 rather than the 15.** So the card's
sixth stat and the page's foot are both gated on **two** operands, and every surface tests both
absences: `RouteEmptyState` / `CarrierEmptyState` / `AircraftEmptyState` name which one a page is
in, and the foot claims an exclusion only where there was one.

---

## Entity resolution

Measured against the full 2015–2026 window at `DATA AS OF 2026-09`. Tests:
`pipeline/tests/test_resolution_invariants.py`.

**`dim_airport` needs `WHERE is_latest` on every join.** It is keyed on `airport_seq_id`,
the point-in-time key, and **5,033 `airport_id`s carry more than one `seq_id` row**. An
unfiltered join fans out and multiplies result rows — a wrong total rendered under a
`DATA AS OF` badge, which is worse than an error. Exactly one `is_latest` row exists per
`airport_id`: 0 ids have none, 0 have more than one.

**Zero join orphans.** 0 carriers, 0 airports, 0 aircraft types appear in the facts without
a dimension row. An unresolvable id still degrades to the raw id rather than `—`: absence
of a *name* is not absence of *data*.

**Code collisions only ever bite the reverse lookup** (`/route/<pair>`,
`sql/03_queries/lookup_airport_by_code.sql`).
`carrier_code` is reused — **113 codes map to more than one `airline_id`** across
`dim_carrier`, and 63 airport codes collide table-wide (distinct `(airport_id, code)` pairs
across **all** of `dim_airport`'s history, not just the current `is_latest` row). Scoped to
what actually flew in-window, **both are 0** (114 carriers, i.e. distinct `op_airline_id`
values in `fct_segment_month`). `id → code` is a function, so collisions cannot affect
*display*; they only ever break the *reverse* lookup, code → id.

These are three different populations, and it matters which one a given count describes. The
figures above measure the two extremes (all history vs. in-window-only); the reverse lookup
lands on a third, in between, that neither extreme covers:

| Population | Colliding airport codes |
|---|---|
| All of `dim_airport`'s history (every `airport_seq_id` row, `is_latest` or not) | 63 |
| `is_latest = TRUE` rows only, **not** scoped to what flew in-window | **39** |
| `is_latest = TRUE` **and** the `airport_id` appears in `fct_segment_month` | 0 |

**`WHERE is_latest` alone does not make a code unique** — it is scoped per `airport_id`'s own
seq chain, not per code, so two *different* `airport_id`s that happen to share a code can
each carry their own `is_latest = TRUE` row at the same time: 39 codes do. `AUS` is one —
`airport_id` 10423 "Austin - Bergstrom International" (72,554 traffic rows) **and**
`airport_id` 16440 "Robert Mueller Municipal" (closed since 1999, 0 traffic rows) both come
back `is_latest = TRUE`. Without a fact-presence filter, whichever row the driver returns last wins the reverse-lookup map in
`app/src/lib/resolve.ts` silently — Robert Mueller today, for a page that says `DATA AS OF`
this month. Restricting to `airport_id`s that actually appear in `fct_segment_month`
(`lookup_airport_by_code.sql`'s fact-presence clause) is what takes colliding codes from 39
to 0, which is why the reverse lookup needs that clause and `is_latest` is not sufficient
alone — `pipeline.tests.test_resolution_invariants`'s in-window scoping already matched this,
which is why it never caught the gap here.

**How that clause is written is a performance decision, and it is now on a hot path.** It
shipped as a correlated `EXISTS (… WHERE f.origin_airport_id = id OR f.dest_airport_id =
id)`; the `OR` across two columns defeats a hash semi-join, so DuckDB re-scanned every
fact row per candidate. Measured warm, read-only: **43–51 ms**, against 1.8–2.4 ms for the
dimension-only `lookup_airport_code_exists.sql` and ~7–9 ms for the route pivot it precedes.
Since `app/src/proxy.ts` now runs it on every `/route/*` request to decide cacheability, it
was rewritten as a semi-join against `origin_airport_id UNION dest_airport_id`: **8 ms** at
the default thread count, 17 ms capped to `threads=2`, selecting exactly the same airports.
The old form measures the same at 2 threads as at 12 — it does not parallelise at all, which
is the tell that it was re-scanning the fact table rather than probing a hash table.

*Exactly* the same is the load-bearing half, and it is measured rather than argued:
`test_reverse_lookup_selects_exactly_the_fact_present_current_airports` runs the shipped
`.sql` file over **every** `is_latest` code and diffs its result set against the `EXISTS`
form's in both directions (1,054 airports, 0 either way). Both forms are equivalent by
construction — membership in `origin ∪ dest` *is* what that `EXISTS` tests, NULLs included —
but the same test rejects a plausible near-miss: an `origin`-only predicate loses 50
destination-only airports. Two other rewrites were measured and rejected: `id IN (origins) OR
id IN (dests)` is 80 ms (two mark joins, no shared scan), and `UNION ALL` in place of `UNION`
is 21–22 ms (two probe values per fact row instead of 1,054 distinct ones).

### Airport coordinates, and the six that are east of the antimeridian

Measured against the 1,054 fact-present airports (`fct_segment_month`'s origin ∪
dest, joined on `is_latest`). Recorded here because anything that places an airport
geographically depends on both facts, and neither is guessable from the schema.

**Every fact-present airport has coordinates.** `lat` and `lon` are NULL for **0** of the
1,054. A geographic view needs no "not drawn, coordinates missing" disclosure, which is
otherwise exactly the kind of gap this repo insists on stating.

**Six carry a POSITIVE longitude**, and a naive `lon < some_western_bound` test silently
misfiles all of them:

| Code | Name | State | Lat | Lon |
|---|---|---|---:|---:|
| GUM | Guam International | TT | 13.48 | 144.80 |
| UAM | Andersen AFB | TT | 13.58 | 144.93 |
| ROP | Benjamin Taisacan Manglona International | TT | 14.17 | 145.24 |
| TIQ | Francisco Manglona Borja Tinian International | TT | 15.00 | 145.62 |
| SPN | Francisco C. Ada Saipan International | TT | 15.12 | 145.73 |
| **SYA** | **Eareckson AS (Shemya)** | **AK** | **52.71** | **174.11** |

Note that the positive-longitude list is **not** the list of airports in the Pacific panels, and
seeding one from the other is how the "6 airports reach `pac`" figure came to be wrong in six
files at once: **PPG is negative-longitude and southern-hemisphere**, so it is absent here while
being the airport that decides the Pacific layout. Measured over the trailing 12, seven
fact-present airports reach a Pacific panel — GUM, HNL, PPG, ROP, SFO, SPN, TIQ — and MDY and UAM
each reach one in a single earlier month (2021-09 and 2015-08).

**SYA is the trap.** It is in *Alaska*, and the western Aleutians cross the antimeridian, so a
predicate of the shape "Alaska means `lon < −129`" excludes a genuinely Alaskan airport while
handing it to whatever branch catches everything else. Normalizing `lon > 0 → lon − 360` puts
Shemya at −185.9°, contiguous with the rest of the Aleutian chain (which reaches −176.6°), and
Guam at −215.2°.

Two further groupings that a "lower 48 / Alaska / Hawai'i" split gets wrong, for the same
reason — the fallback branch catches whatever the two explicit tests miss:

- **American Samoa is in the southern hemisphere.** PPG (Pago Pago) is at **−14.3°** latitude,
  and Midway (MDY) at 28.2° / −177.4°. A `lon < −150 AND lat < 30` test for Hawai'i catches
  both, giving a "Hawai'i" population spanning 42° of latitude when Hawai'i itself spans 2.3°.
  Pulling them out of Hawai'i is necessary and **not sufficient**: a single Pacific panel holding
  the Marianas, American Samoa and Midway spans roughly 5,000 km, so a fit scaled to that extent
  puts Tinian and Saipan — 18 km apart, on an **undirected** route filing 77,548 seats over the
  trailing 12 (`fct_route_month`, since a map draws one arc per undirected route;
  `fct_segment_month`'s directed halves are 39,397 and 38,151) — **2.73px** apart even at full
  canvas width. Conversely, under the shipped Marianas-scaled `pac` fit, PPG would land at
  (1892.5, 1102.0) and MDY at (1367.6, −429.7), both off a 960×544 canvas. Those two are
  counterfactuals under one specific rect: `fitPanels`'s `ox`/`oy` move with it, so re-derive
  them rather than carrying them forward. Three panels, not
  one: `pac` (`lon < −200`), `sam` (`lat < 0`) and `nwhi` (Midway). Note that `lon < −200` is
  raw longitude east of **160°E**, not the antimeridian — the band between them falls to `nwhi`,
  which is labelled MIDWAY. Nothing in this dataset is there, but `dim_airport` carries AWK, KWA
  and MAJ, and `albers.ts` records why the boundary is left where it is.
  Their union is exactly the one `lat < 30 AND lon < −160` test they replace, which is what makes
  the split unable to move a point into or out of any other panel. Encoding and rects:
  `docs/design/system.md` § The map.
- **Puerto Rico and the USVI extend the conterminous bounding box in BOTH directions**, so no
  single rectangle holds them and the lower 48 legibly. They span lat 17.70 → 18.49 and lon
  −67.15 → −64.71, against a conterminous fact-present extreme of **PQI (Maine, −68.05°)** in
  the east and **EYW (Key West, 24.56°)** in the south. Every one of them is therefore east of
  every airport in the lower 48 — by up to 3.34° — *and* 6.86° south of the southernmost.

### The other two reverse lookups

`/carrier/<code>` and `/aircraft/<short_name>` need the same code → id direction, via
`sql/03_queries/lookup_carrier_by_code.sql` and `lookup_aircraft_by_name.sql`. Both are
modelled on the airport file and both carry its fact-presence semi-join, measured warm and
read-only against the correlated `EXISTS` form they replace:

| lookup | correlated `EXISTS` | plain `IN (SELECT col …)` | shipped (`IN (SELECT DISTINCT col …)`) |
|---|---|---|---|
| carrier | 15.1–15.8 ms | 4.6–5.6 ms | **3.5–4.0 ms** |
| aircraft | 23.2–24.5 ms | 4.9–5.1 ms | **4.5–4.6 ms** |

Neither needs an `is_latest` analogue, and that is measured rather than assumed: `dim_carrier`
is one row per `airline_id` and `dim_aircraft_type` one row per `code` (0 ids with more than
one row, either table), so there is no seq chain to collapse and nothing to fan out.

**For carriers the fact-presence filter is the *whole* of what makes a code a key**, since
there is no `is_latest` to share the load. Unscoped, **113** `carrier_code`s map to more than
one `airline_id`; scoped to the 114 airlines that actually filed a T-100 Segment row, **0** do.
`VX` is the `AUS` shape exactly — `airline_id` 21171 "Virgin America" (real in-window traffic)
and 19995 "Aces Airlines" (a defunct Colombian carrier, 0 filed rows). `CP` fans out to three.

**What the filter therefore makes a 404, and what `/carrier/<code>` may honestly say about
it.** The filter is not a tie-breaker between near-equals — it removes
the overwhelming majority of the table. **1,546 of `dim_carrier`'s 1,660 distinct codes have no
fact-present holder at all** — 1,660 is the count of DISTINCT `carrier_code`s; 1,781 is the
table's row count, one per `airline_id`, and 1,660 − 114 fact-present carriers = 1,546 exactly.
So a code that is real, recognized by BTS, and simply never filed a T-100 Segment row in this
window is the **common** carrier 404, not the exotic one: `PA` (Pan American World Airways —
`airline_id` 20384 and 20386, plus 20389 "Florida Coastal Airlines") reaches it by exactly the
same path as `ZZ`, which is in `dim_carrier` not at all.

**Telling those two apart needs its own lookup** — `sql/03_queries/lookup_carrier_code_exists.sql`,
mirroring the airport file's existence-only shape but returning `id`/`name` as well as `code`.
Without it the page can only state the thing true of both (*nothing has filed under this code*)
rather than calling Pan Am unknown. With it, `/carrier/<code>` makes the same two-way split
`/route/<pair>` has: `ZZ` 404s
"unknown carrier code"; `PA` 404s "recognized by BTS ... none of which has filed a T-100
Segment row", naming every holder.

**Naming "every holder" is load-bearing, not cosmetic — a carrier code can hold more than one
airline_id, same as an airport code can hold more than one `airport_id`.** Of the 1,546
never-filed codes, **95 name MORE THAN ONE airline** (1,648 total `dim_carrier` rows sit behind
those 1,546 codes; worst case is 3). `PA` is that worst case: two rows both named "Pan American
World Airways" (20384, 20386) plus a *third*, "Florida Coastal Airlines" (20389) — a genuinely
unrelated carrier that happens to share the code. A 404 reading "`PA` is Pan American" — this
file's own phrasing before this measurement — silently picks one of three, which is the exact
`AUS` failure shape one dimension over: whichever holder a template happened to name first would
be an arbitrary, confident answer about the wrong airline. `app/src/lib/carrier.ts`'s
`carrierNotFoundReason` lists every one of `carrierHoldersByCode`'s rows instead.

**A resolvable carrier with an empty trailing-12 table is normal, not an error.** **46 of the
114 fact-present airlines last filed before 2025-10** (measured, 40%) — Virgin America's last
month is 2018-03 — which is why `/carrier/<code>` renders the full-window chart independently
of the trailing-12 table and names the range the chart can actually draw. Same shape as the
12,489-of-23,483 route pairs recorded under § Route identity.

**For aircraft the filter is not enough, and this is where the airport result stops
generalising.** 12 `short_name`s map to more than one `code` across `dim_aircraft_type`;
fact-presence takes that to **1**, not to 0:

| `short_name` | code | designation | rows | seats | departures | filed |
|---|---|---|---|---|---|---|
| `CE-180` | `030` | CESSNA 180 | 183 | 994 | 441 | 2015-01 → 2024-07 |
| `CE-180` | `031` | CESSNA 180A/B | 131 | 557 | 189 | 2016-05 → 2025-11 |

Both really flew, so **no scoping resolves this and neither code is the right answer**.
Restricting to the trailing 12 months makes the collision vanish *today* — only `031` filed in
the current window — which is why an in-window-scoped count records 0 collisions — and brings
it back the first month both types file. That would be the worst available failure shape: a
production error on a URL that worked last month, arriving as data rather than as a code
change. The scope stays all-time.

**So the decision is: a colliding slug fails loudly, and carries its candidates.**
`app/src/lib/resolve.ts`'s `insertUniqueByCode` refuses to fold a repeated slug into its map
and throws `AmbiguousCodeError`, which is a distinct class rather than a bare `Error` for one
reason — for aircraft this is not a should-never-happen, so `/aircraft/CE-180` is a *reachable*
URL and the page for it must name both airframes. The error therefore carries `code` and the
full `ids` list, so a caller renders a disambiguation instead of re-parsing a message. Nothing
is left in the map on collision: a half-populated map is how "fail loudly" decays back into
the arbitrary first-row-wins answer the guard exists to refuse.

**`AmbiguousCodeError` names exactly two ids, and that is a documented bound rather than a
general one.** `insertUniqueByCode` throws on the *second* colliding row, carrying
`[existing.id, row.id]`, so a three-way collision would surface as two — and `/aircraft`'s
ambiguity 404, which renders one named airframe and one Explorer permalink per id, would omit
the third in silence. Unreachable today: exactly one fact-present short-name collision exists
(`CE-180`), with exactly two codes. But three-way collisions are not hypothetical in this
catalog — unscoped `CP` returns **three** airlines (above), and only the fact-presence clause
takes that to one. Accumulating every colliding row before throwing is the general fix; it is
deliberately **not** taken, because the delete-on-collision semantics above (nothing is left in
the map) is what stops a caught error from leaving a first-row-wins map behind, and changing
both at once for an unreachable case buys nothing. If a fact-presence filter ever stops
delivering uniqueness, this is the line to revisit first.

The alarm for a *new* collision is
`test_aircraft_reverse_lookup_collides_on_exactly_the_known_CE_180_pair`, which pins the
colliding set **exactly** — `[("CE-180", ["030", "031"])]` — rather than asserting `<= 1` or
excluding `CE-180`. A second ambiguous short name would pass any weaker assertion in silence
and then surface as a 500 nobody signed off on. An in-window-scoped collision test cannot see
the `AUS` pair at all, which is exactly how this class of test goes blind.

**One gap is recorded rather than closed.** The column-side `upper()` in both new lookups is
inert against today's data — 0 lower-case `carrier_code`s, and the single lower-case
`short_name` (`330-9neo`, code 824) has never filed a row, so the fact-presence clause removes
the only row that would notice. Mutation-tested: removing either `upper()` kills no test. Both
are kept, because the day BTS files an A330-900neo that fold is the only thing making
`/aircraft/330-9NEO` resolve, and its absence would be a silent 404. Case-insensitivity that
*is* exercised lives in `runSlugLookup`'s input fold (removing it reddens three tests).

**15 fact-present `short_name`s are not URL path segments**: `A320-1/2`, `B767-2/R`,
`B767-3/R`, `CE-206/7`, `CL-604/5`, `CRJ-2/4`, `RJ100/ER`, `SF-340/B`, `FLT/AMPH` carry a `/`,
and `AS350 B2`, `DO-328 J`, `MAX 8`, `MAX 8-20`, `MAX 9`, `METRO 23` carry a space. Percent-
encoding is not an option here — `app/src/proxy.ts` exists because Next re-encodes the query
string, and `%2F` in a path is its own hazard. Replacing both characters with `-` **is
injective over all 112 fact-present short names** (0 collisions, measured), so it is a safe
slug scheme; `test_aircraft_short_names_survive_a_url_path_segment` pins that so a future
refresh that makes it unsafe fails a test rather than a route.

**That list was 16 until 2026-08-07, and the name that left it is the rule worth keeping.**
`T_AIRCRAFT_TYPES` carries **current identity with no name history** — one row per
`AC_TYPEID`, whose `BEGIN_DATE`/`END_DATE` date the *type*, never the *name* — exactly like
`dim_carrier`'s `carrier_code` (see the hard rule in `CLAUDE.md`). So BTS can rename a type
under a built warehouse and nothing in the data flags it. Measured: code **699** was
`A321/LR` on `aircraft_types_20260729` and is `A321nXLR` on `20260807`; its `LONG_NAME` moved
from `AIRBUS INDUSTRIE A321/LR` to `AIRBUS INDUSTRIE A321neoXLR` in the same refresh. The raw
extract carries only the new name — there is no superseded row to fall back to.

Three consequences, all of them observed rather than predicted:

1. **A rename is not a data movement, and the two are easy to confuse.** The rename reddened
   17 assertions and one `app/smoke.sh` needle (`B757-2 overtakes A321/LR · 2018`). Every
   underlying *number* was unchanged — JFK–LAX's yearly leader table re-measured
   byte-identical, ATL–MCO still crosses over in 2018, and 699's carrier gauge spread came
   back at the same two ends. Re-measure before concluding the facts moved; the spread's
   current figures are in [`../design/system.md`](../design/system.md) § Charts, where they are
   quoted as a live measurement rather than as evidence about a past refresh.
2. **A fixture can lose the property it was chosen for.** `A321/LR` was *the* worked example
   for the slug transform, and `A321nXLR` carries no separator at all — so the renamed type
   cannot exercise the mechanism, and the assertions would have passed against the very bug
   they exist to catch. The fixtures moved to **`A320-1/2`** (code 694), chosen on traffic and
   on still-filing: 1,014 M seats over the full window, and still filing in 2026-09. `B767-2/R` reads
   like a fine substitute and is a trap — 35 rows, and it stopped filing in 2020-10.
3. **Prefer a fixture whose slug has two separators.** `A320-1/2` exercises the `3^2`
   candidate expansion where `A321/LR` only reached `3^1`.

**38 names carry no separator, 64 carry one and 10 carry two.** The maximum is 2, which is the
headroom under `MAX_SLUG_SEPARATORS = 4`.

**The app side re-pins the same measurement.** `slugFor()` in
`app/src/lib/aircraftSlug.ts` is that transform; `aircraftSlug.test.ts` enumerates every
fact-present type through the ordinary pivot and asserts **113 codes → 112 distinct slugs, with
`CE-180` the only repeat and that repeat being the short name colliding with itself** rather than
two names flattened together. The distinction matters: a future BTS refresh could collide two
*distinct* names (the transform maps two characters onto one that already occurs in `B737-8`), and
that would be a new failure, not this one. The separator count is pinned in the same test — **max
2 across all 112 slugs** — because resolving a slug expands it back into `3^n` candidate short
names, which is capped at 4 separators.

---

## Where these are enforced

`pipeline/invariants.py` holds the rules as pure functions, deliberately knowing nothing
about DuckDB or Parquet so they stay reviewable. `pipeline/mainline_map.py` holds the
date-ranged rollup, loaded from the checked-in `pipeline/reference/mainline_group.csv`.

Two test layers:

- `test_invariants.py` / `test_mainline_map.py` — the rules in isolation, always run.
- `test_invariants_against_real_data.py` — the same rules over a real extract, **skipped
  when `data/raw/` is empty** so a fresh clone stays green. Run `make fetch` locally
  to enable them. This layer is what caught both refinements above; neither was visible
  from synthetic values.

**That skip is load-bearing, and CI now compensates for it — but only in the one job that
restores raw.** The per-PR `check` job (`.github/workflows/ci.yml`) restores the warehouse but
not `data/raw/`, so this layer skips there by design, same as on a fresh clone — and that job
greps the pytest output for the skip *reasons* that mean the restore itself broke (`no built
catalog`, `no built Parquet warehouse`), so a silently-broken restore still fails loudly even
though a by-design skip does not. `verify.yml` runs nightly, restores `data/raw/`, and runs
`make check` — so this layer executes against the real 2015–2026 window automatically, once a
day, with nobody's laptop involved. Full accounting:
[architecture/pipeline.md](../architecture/pipeline.md#toolchain).

The underlying caution still holds on any machine or job that skipped for lack of data: a green
suite without `data/raw/` mounted is a materially weaker claim than the same number with it, and
the count alone does not say which one produced it — read the skip reasons, not just the
totals.

# Architecture & hosting

## The fact that makes this nearly free

**This is a read-only dataset that changes once a month. There are no writes, ever.** So you
never need a database *server*. That single realization is worth ~$25/mo.

## Shape

```
GitHub Actions (monthly cron)
  └─ Python ingest ──→ Parquet ──→ build upgauge.duckdb
                                      │
                                      ├─→ Cloudflare R2 (artifact storage)
                                      └─→ upgauge.duckdb + data/parquet/, both baked
                                              │            into the container image
                                      Next.js app (single deployable)
                                        - route handlers query DuckDB via @duckdb/node-api
                                        - all query logic lives in .sql files
                                              │
                                      Hetzner  ←  Cloudflare CDN (free tier)
```

> The `.duckdb` file is a thin catalog of views over *relative* `data/parquet/` paths, not
> a database that carries its own data — see [Portability test](#portability-test) below.

**Single Next.js deployable.** No separate API service — one container, one box, one deploy.
Python exists only in the ingest pipeline, which runs in CI, never in prod.

**Query logic lives in `.sql` files, never in Python or TS string literals.** This lets the
Python pipeline and the TS server share definitions, and keeps a future DuckDB-WASM port
possible.

## Cost

| Item | Cost |
|---|---|
| Ingest — GitHub Actions monthly cron | $0 |
| Artifacts — Cloudflare R2 (10GB + zero egress on free tier) | $0 |
| App — **Hetzner `cx23`, 2 vCPU / 4GB, always-on** | $6.49/mo |
| IPv4 address — **required, see below** | $0.60/mo |
| CDN + DNS — Cloudflare free tier | $0 |
| Domain — subdomain of owned `shipman.dev` | $0 |
| **Total** | **$7.09/mo** |

Measured in the Hetzner console 2026-08-19, in USD. The account holds a $25 credit ≈ **3.5
months**; revisit before it runs out.

> **The IPv4 is not optional.** `ghcr.io` publishes no AAAA record and Hetzner provides no
> NAT64/DNS64 — measured on an IPv6-only `cx23` in `nbg1`: `dig AAAA ghcr.io` against
> `2a01:4ff:ff00::add:1` returns nothing while `deb.debian.org` returns a real address through
> the same resolver, and `curl -6 https://ghcr.io/v2/` fails with "Could not resolve host". An
> IPv6-only box can never pull the image.

---

## Why this box — the survey

Two criteria decide it, and neither is price. **DuckDB aggregation wants RAM** (1–2 GB per
thread), and **cold starts land on shared links** — the growth mechanic is someone clicking a
pasted URL, so a sleeping box is a product problem, not a latency nit.

Surveyed 2026-07. The Hetzner row was re-measured 2026-08-19 in USD when the box was
actually bought; the rest are as surveyed, so compare currencies before re-ranking.

| Option | Cost | Resources | Assessment |
|---|---|---|---|
| **Hetzner `cx23`** | **$6.49/mo** (+$0.60 IPv4) | 2 vCPU / 4GB / 40GB NVMe / 20TB | **Chosen.** Best RAM-per-dollar from a reputable host. Always-on, no cold start. EU regions only; the nearest US equivalent, `cpx21`, is $37.49/mo. |
| **Google Cloud Run** | **$0** at this traffic | container, scale-to-zero | **Strongest $0 option.** Free tier: 2M req + 180k vCPU-s + 360k GiB-s/mo. Container-based, so it *passes* the portability test. Cold start is the risk — a baked-in image is fat, and under the catalog-over-Parquet shape it's `data/parquet/` (100 MB over the full 2015–2026 window; not the thin `.duckdb` catalog file) driving that image size. Free tier is per-*account*, not per-project; `us-central1/east1/west1` only. |
| **Self-host + Cloudflare Tunnel** | **$0** | whatever you own | Underrated: `cloudflared` is free and unlimited, needs no open ports or static IP, and the domain is already required to be on Cloudflare, so it composes. Trades cash for home uptime/power/ISP risk. |
| Contabo VPS 10 | ~€4.50/mo | 8GB | Most RAM per euro found. Weaker reliability reputation — the tradeoff is real. |
| Oracle Cloud Always Free | $0 | ARM Ampere A1 | Free-tier A1 cut to 2 OCPU / 12GB in June 2026; reclamation risk. Fine as a $0 mirror, not the only copy. |
| Netcup | ~€3.35/mo | 2 vCPU / 2GB | Cheapest entry, but 2GB is already too small. |
| Fly.io 1GB | $5.70/mo | 1 vCPU / 1GB | The original pick. *More* than Hetzner, no free tier for new orgs, and 1GB spills to disk on Explorer group-bys. |
| Fly.io 2GB | $10.70/mo | 1 vCPU / 2GB | Sizing up to a still-marginal 2GB makes Fly the most expensive option surveyed. |
| Render Starter | $7/mo | shared CPU | Always-on. Free tier sleeps after 15 min idle — disqualifying for shared links. |
| Railway Hobby | $5/mo + usage | usage-billed | No permanent free tier as of 2026. No advantage over Hetzner. |
| Linode / Vultr | ~$5/mo (1GB) | 1GB entry | ~$12 at 2GB, ~$24 at 4GB. Far worse RAM-per-dollar. |
| AWS Lightsail | ~$10/mo entry | — | No advantage at any tier. |
| Koyeb | $0 (2 nano services) | nano | Too small for DuckDB. |
| Cloudflare Containers | $5/mo (needs Workers Paid) | usage-billed | Not cheaper, and provider-specific — fails the portability test. |
| Cloudflare Pages, fully static | $0 | — | Blocked by a **20,000 files/site** cap on free (100k paid), and DuckDB-WASM is a ~33MB binary with known feature-parity gaps. |

**If $0 matters more than hands-off operation**, the honest ranking is Cloud Run, then
self-host + Tunnel. Both are legitimately free at this traffic and neither compromises
portability. Measure Cloud Run's cold start with the real image before committing.

**A hybrid stays available:** prerender the finite entity sets as static, keep the server for
route pages and the Explorer. An optimization, not a v0 requirement — but the sets are small
enough that it stays on the table. Measured against `fct_segment_month`, quarantined rows
excluded, trailing 12 (2025-10 → 2026-09) and all-time (2015-01 → 2026-09):

| Entity | trailing 12 | all-time |
|---|---|---|
| airports (`origin` **or** `dest`) | 751 | 1,050 |
| carriers | 68 | 114 |
| aircraft types | 70 | 111 |

**These `all-time` numbers are quarantine-EXCLUDED, which makes them the wrong universe for the
sitemap** — do not quote them as "how many entity pages exist." A quarantined row
(`load_factor > 1.0`, CLAUDE.md) is still a real filing and its page still 200s, so excluding it
silently undercounts. `docs/product/scope.md` § D2 has the number that answers "how many entity
pages get indexed" — `/sitemap.xml`, **quarantine-INCLUDED**: 1,054 airports, 114 carriers, 111
aircraft, 22,947 routes, **24,231** total (which includes `/watch` and its four presets — not
entity pages, and not part of this table's breakdown).

Airports and carriers happen to land close to those figures (1,050 vs. 1,054; 114 both ways — no
fact-present carrier's entire row history is quarantined). **Aircraft types' `111` here is a
different count entirely, and its match to the sitemap's `111` is coincidence, not agreement:**
this row counts distinct BTS `aircraft_type` CODES, quarantine excluded (113 all-time, 111 once
quarantine-only codes drop out); the sitemap counts distinct URL-routable SLUGS, quarantine
included (113 fact-present codes → 112 short names → 111 once the ambiguous `CE-180` is
excluded, `sql/03_queries/sitemap_aircraft.sql`). **Never key a build list on this table's
counts — re-derive them the way the sitemap does.** They are computed independently and drift
the moment either side changes.

The three page types together are ~1,275 all-time URLs, three orders of magnitude below the
20,000-file cap above and nowhere near a build-time problem. Route pages are the set that is not
finite in the same sense — **22,947** undirected pairs — which is why the split is entity pages
static, routes served.

**22,947 and 23,483 are both real and answer different questions.** 23,483 is
same-airport-INCLUSIVE; 22,947 excludes the 536 same-airport pairs (`docs/data/invariants.md`
§ Route identity). A same-airport "route" has no `/route/<pair>` page at all — `routePair.ts`
404s it as "not a route between two airports" — so only 22,947 belongs in a count of pages.

**Count airports at both endpoints, or the number is wrong by a third.** Origin-only gives 744
/ 1,002, and that is not a rounding difference: it is the same silent halving
`../product/features.md` measures on `/airport/SEA` (26,749,602 seats against 53,453,605 over
the same trailing 12). A prerender list built from
`origin_airport_id` alone would simply never emit pages for the 48 airports that only ever
appear as destinations.

---

## Public from day one — what that commits us to

- **Host at `upgauge.shipman.dev`** — a subdomain of an already-owned domain, so no purchase
  for v0. The subdomain must sit **behind Cloudflare (proxied / "orange cloud")**: point it
  at the app host (CNAME + provisioned cert) with Cloudflare in front. If `shipman.dev`'s
  nameservers aren't already on Cloudflare, either move them or use a partial (CNAME) setup
  — the free CDN in front is what makes the numbers work.
- **Basic rate limiting** at the Cloudflare edge (free tier) on the paths that reach the origin
  uncached — `/api/`, `/explore`, the OG cards and all four entity prefixes — enough to stop a
  scraper from waking the box constantly (§ What this does not close for the expression and what
  it deliberately omits). No app-level auth.
- **Nothing private ever goes in it.** All data is public DOT filings; keep it that way.

## The actual cost control is caching, not the tier

**A `Cache-Control` header is necessary and not sufficient.** Cloudflare does not cache
`text/html` by default at any plan level, so every HTML `s-maxage` below is inert until a Cache
Rule tells the edge to cache the response. That rule is `deploy/cloudflare/cache-rules.json`,
applied by `make cloudflare-apply` — it is the thing that makes this section true, and the
origin header alone would have every page miss while looking correctly configured. Verified on
the live site: a repeat fetch of `/route/JFK-LAX` returns `cf-cache-status: HIT` alongside
`public, s-maxage=3600, stale-while-revalidate=86400`.

Data changes monthly. Every successful JSON response (`/api/pivot`), plus `/sitemap.xml` and
`/robots.txt`, get:

```
Cache-Control: public, s-maxage=2592000, stale-while-revalidate=86400
```

**HTML page routes — `/explore`, the four entity pages, and `/watch` plus its four
`/watch/:preset` pages — get a shorter one instead:**

```
Cache-Control: public, s-maxage=3600, stale-while-revalidate=86400
```

Not a stylistic choice: § "The gap" below measures why — a 5xx from a page carries whichever
`Cache-Control` the proxy already committed to before the page ran, and a route-handler entry
point that could catch that and set its own header per outcome turned out to be unreachable for
this Next version without discarding the page. The shorter value is `proxy.ts`'s `HTML_CACHE`
constant, bounding that exposure to an hour instead of a month rather than closing it outright.

With Cloudflare's free tier in front, near-zero repeat traffic touches the box regardless —
`stale-while-revalidate` keeps serving from the edge while either value revalidates.

**Leaderboard precompute was specified for three milestones and is retired, not deferred**
(#14). Measured 2026-08-30 at `9b358aa`, against a served build on that commit's warehouse, not
argued: `mart_route_health` is 5,611 rows, and the four `/watch` preset queries cost
**1.9-2.3 ms** each at a warm median (fresh read-only connection per preset, median of ten
runs), **3.8 ms** at the cold worst case (`watch_gauge`; the other three cold runs were
2.0-2.3 ms). End-to-end TTFB on that same build puts `/watch/gauge` at **44-50 ms** — against
`/route/JFK-LAX` at 66-72 ms and `/airport/ORD` at 89-110 ms, neither of which anyone proposes
precomputing. Precompute would have optimised the third-cheapest page on the site and left the
two most expensive per-request.

## Avoid

- Managed Postgres (~$20+/mo, pointless — no writes)
- Mapbox tiles (usage-priced; Natural Earth GeoJSON instead)
- Always-on Redis
- Vercel, if traffic spikes (bandwidth pricing bites)

## Portability test

**The deployable artifact is `upgauge.duckdb` *plus* `data/parquet/` (100 MB, measured
`du -sh data/parquet` over the full 2015–2026 window; it grows with the window), not the
`.duckdb` file alone.** As built, the catalog is views over
*relative* Parquet paths — it carries almost no data itself — so it behaves identically
under `docker run` only if `data/parquet/` is co-located with it and `WORKDIR` is the
directory containing `data/`. **`make portability` proves that by breaking it** — three ways,
each asserting its own signature ([§ below](#the-portability-test-itself)).

Everything is Docker + Parquet + env vars. R2 is S3-compatible. **Do not build on
provider-specific runtimes** (Workers, D1, KV). This must stay a normal app.

**That artifact is published, not just described.** `warehouse.yml` publishes
`warehouse-YYYY.MM.tar.zst` (`upgauge.duckdb` + `data/parquet/`) and `raw-YYYY.MM.tar.zst`
(`data/raw/`, needed only by `make verify`) as GitHub Release assets with build-provenance
attestations. CI restores the first; the container work (#15) consumes the same one, so there is
one producer for CI, the image, and the portability test.

> This constraint earned its keep: swapping the original Fly pick for Hetzner was a one-line
> change precisely because nothing depended on the provider.

### The Dockerfile

Five stages: `uvbin` (the pinned `uv` binary and nothing else), `warehouse` (fetches and unpacks
the published release asset, then rebuilds the marts from `sql/`), `deps` (full
`npm ci`, for the build only), `build` (`next build`; touches no `data/` and no `sql/`, so it
runs concurrently with `warehouse`), `runtime` (`npm ci --omit=dev` plus the warehouse output
copied in). `runtime` runs as `USER node` — confirmed: `docker run --rm upgauge:local id` →
`uid=1000(node) gid=1000(node) groups=1000(node)`. No `output: "standalone"` (§ above).

**The image rebuilds the marts; the asset does not carry them.** `mart_route_health` and the
other nine database objects are a pure function of `data/parquet` plus `sql/02_marts/` and the
checked-in `pipeline/reference/mainline_group.csv` (the `map_mainline_group` table) —
`pipeline/marts.py`'s `build_database` reads the existing `upgauge.duckdb` not at all, it builds
a staging file and renames over it — while the release asset carries a copy frozen at publish
time and `warehouse.yml` republishes only when BTS advances a month. Shipping the asset's copy
therefore froze the served schema to whichever commit happened to be `main` on publish day, and
the failure it produces is the worst shape this file names: a mart column the app reads but the
asset lacks 500s **every** `/watch/<preset>` under `HTML_CACHE` — the proxy commits that header
before the page runs — while `/api/health` keeps reporting **ok**, because `health_catalog.sql`
asks that table for only `op_airline_id` and `health_score`. The rebuild is `RUN make build
MISE=` at the end of the `warehouse` stage; `Makefile`'s own `MISE ?=` comment declares that
override for this case, so there is one definition of building the marts rather than two that
drift. CI does the same after every warehouse restore
([pipeline.md](pipeline.md)), so the container and the gates agree about which SQL produced what
they serve and test.

**The toolchain that does it is BUILDER-ONLY, and that is not a preference.** CLAUDE.md:
`pipeline/` is "Python 3.14 + uv. CI only, never runs in prod." So `uv`, the interpreter,
`pyproject.toml`, `uv.lock` and `pipeline/` all enter the `warehouse` stage, which is discarded;
`runtime` stays `node:*-slim` and copies only `upgauge.duckdb` and `data/parquet` out of it.

**That "only" is asserted as an ALLOW-LIST, because a blacklist provably cannot hold it.**
`pipeline/tests/test_mart_rebuild.py` names what may cross — `/w/upgauge.duckdb` and
`/w/data/parquet` from `warehouse`, `/build/app/.next` from `build` — and refuses every other
source and every other source stage. Measured against the blacklist form it replaced: six ways
of putting the toolchain into the shipped image all passed, and the worst of them is
`COPY --from=warehouse /w/pipeline ./pipeline`, spelled exactly like the two COPYs the runtime
stage already has, which a rule normalising `./pipeline` to `pipeline` never sees. Also passing:
`COPY --from=warehouse /opt/venv /opt/venv`, which ships CPython *and* duckdb;
`COPY --from=warehouse /usr/local/bin/uv`; `RUN /opt/venv/bin/python -m pipeline.marts`, whose
interpreter is preceded by a `/` rather than a space; and `ENV PATH=/opt/venv/bin:$PATH`, which
copies nothing and runs nothing. So the file also refuses any instruction that merely NAMES a
builder-only path. All six now die, each on a named assertion.

The check is **per stage**, and that is the property rather than the string: every path and
token it refuses is deliberately true of `warehouse`, so a whole-file form of the same test is
red against a correct Dockerfile (run, and confirmed red).

**That guard is INSTRUCTION-level, and instructions are not the artifact.** It proves no
instruction introduces Python; it cannot prove the built image lacks it. `node:*-slim` starting
to ship `python3`, or an apt dependency pulling one in transitively, satisfies every assertion
above while putting an interpreter in production. **So the artifact is asserted too, by one
check in `app/smoke.sh`'s container mode:** `docker exec` into the running container, resolve
`python3`, `python` and `uv` on its PATH, and test for `/opt/venv`, `pipeline`, `pyproject.toml`
and `uv.lock` under its WORKDIR. `/opt/venv` is there because PATH cannot see it — it is the
warehouse stage's `UV_PROJECT_ENVIRONMENT`, carries CPython *and* duckdb, and copying it whole
adds nothing to PATH. `sql` is deliberately not probed; the runtime stage copies it on purpose.

**The probe's last act is to print `scanned:` unconditionally, and the check is an anchored
equality against `scanned: none`.** A failed `docker exec`, an absent container and an
unresolvable `sh` all yield an empty string, so a check shaped as "the output does not contain
python3" reports `ok` for a probe that never ran — this file's § on `app/smoke.sh`'s
self-defects is a list of that shape. Empty, crashed and dirty are three different reds, and the
FAIL line names what was found.

**It is CONTAINER-ONLY, which makes the container's check set no longer a SUBSET of host
mode's.** There is nothing for host mode to assert: this checkout carries `python3`, `uv` and
`pipeline/` by design, so a host-mode form would be red against a correct tree and would then be
"fixed" into something that passes for any input. The two totals therefore reconcile as
**host − 10 host-only + 1 container-only**, and each mode prints the term it is missing (§ The
portability test itself). `pipeline/tests/test_mart_rebuild.py` holds the check's own guards: it
executes the probe against planted artifacts, binds the names it looks for to the
instruction-level allow-list's `_CI_ONLY_SOURCES`, and pins the sentinel — deleting a smoke check
otherwise leaves `make check`, `make app-check` and `make app-smoke` green and merely reports a
smaller number that nothing compares against.

**Three pins, one source.** `NODE_VERSION`, `PYTHON_VERSION` and `UV_VERSION` each restate a
`mise.toml` pin, and all three are asserted equal to it. Until the mart rebuild landed, the
`NODE_VERSION` equality was claimed in prose by this file, by the Dockerfile's own comment and by
`image-contract.yml`'s `mise.toml` path entry, and tested nowhere. It matters more now than it
did: `UV_VERSION` and `PYTHON_VERSION` decide which uv resolves `uv.lock` and which interpreter
runs `pipeline.marts` inside the image, so a drift there means the container's marts were built
by a toolchain no gate in this repo ran under. `uv` arrives by `COPY --from` of its own pinned
image — `node:*-slim` carries no Python to `pip install uv` with, and a curl-pipe-to-shell is the
wrong trade for a build that already pins everything else. `UV_MANAGED_PYTHON` makes uv fetch
the exact CPython rather than resolve `>=3.14,<3.15` against whatever it finds, and
`uv sync --frozen --no-dev --no-install-project` is what pins DuckDB to `uv.lock`'s.

**The `curl`/`tar` layers stay ahead of every `COPY` the rebuild needs.** They depend only on
`WAREHOUSE_TAG`, so an edit to `sql/` or `pipeline/` invalidates from `COPY sql` downward and
does **not** re-download the release asset. Ordering, not tidiness: reversed, every mart-SQL
change would re-fetch the tarball.

**The WORKDIR contract above is asserted at BUILD time, not left for the first query to
discover.** `warehouse`'s extraction is followed by three `test` assertions — `upgauge.duckdb`
at the tarball root, `data/parquet` a directory at the tarball root, `data/raw` absent — so a
future change to `warehouse.yml`'s packing step fails the image build instead of shipping a
container that starts cleanly and then fails every query. **Confirmed by mutation**: changing
the extraction to `mkdir -p x && tar --zstd -xf w.tar.zst -C x` (landing `upgauge.duckdb` one
directory down) fails the BUILD at `RUN test -f upgauge.duckdb …` with exit code 1 — it never
reaches `docker run`, and never reaches a query.

**`--read-only` works with no tmpfs mount.** Every DB-touching route in this app already carries
`export const dynamic = "force-dynamic"`, so there is no ISR page cache and no on-demand
revalidation write to `.next/cache` at request time, and `db.ts` opens the database
`access_mode: "READ_ONLY"` always — no candidate write path survives from either direction.
Measured: `docker run --read-only` served `/`, `/explore`, all four entity pages, `/watch`,
`/sitemap.xml` and `/api/health` at 200 with an empty, error-free log. No tmpfs mount is added;
if a future page ever needs one (most likely `/srv/upgauge/app/.next/cache`), add
`--mount type=tmpfs,destination=/srv/upgauge/app/.next/cache` to the run command rather than
dropping `--read-only`.

**Two independent things make an image from an identical tree non-reproducible, and the size
figures in this section are bounded by both.**

The first is that the base image is TAG-pinned, not digest-pinned.
`node:26.15.0-slim` is a moving target: Debian security rebuilds re-push the same tag, so
two `make image` runs from an identical tree can produce different images — the opposite of the
reproducibility argument the Makefile makes for `WAREHOUSE_TAG` a few lines from it, and it
invalidates the `.Size` and layer counts below whenever it happens. Accepted deliberately: a digest
pin freezes out those same security rebuilds until someone bumps it by hand, which is a patching
policy decision, not a Dockerfile tidy-up. Keep `ARG NODE_VERSION` equal to `mise.toml`'s `node`
(26.15.0 today) so the container runs the Node the gates ran against. **Open follow-up**, not a
finding: if this ever ships behind an SLA, decide digest-pin-plus-renovation versus tag-pin
explicitly.

**The second is the mart rebuild, and it is new.** `upgauge.duckdb` is not byte-stable — the
repo's own reproducibility gate says so and hashes each object's exported Parquet instead of the
file (`pipeline/marts.py`'s `_digest_object`). Measured: three consecutive `make build` runs on
an identical tree produced three different file sha256s while every one of the ten objects stayed
content-identical. Before the rebuild landed, that file arrived from the release tarball
byte-identical on every build, so the `COPY --from=warehouse /w/upgauge.duckdb` layer had a fixed
digest; now it moves on every cache-cold build. **Nothing gates on an image digest** — `image.yml`
keys on `<warehouse-tag>-<sha>` and `image-smoke` asserts identity from `/api/health`'s
`build.sha`, neither of which reads a layer hash — so the impact is confined to the `.Size` and
layer figures above, exactly as the tag pin's is. What the container SERVES is unaffected: the
objects are identical, which is the property `make verify` was always asserting.

**The build context must contain only tracked files, or the image depends on what this host has
run.** `app/tsconfig.tsbuildinfo` and `app/next-env.d.ts` are generated, gitignored and untracked;
both are regenerated inside the `build` stage, so neither belongs in the context. Left in, they
were load-bearing by accident: one `make app-check` rewrites `tsconfig.tsbuildinfo`, which
invalidates `COPY app ./app`, which re-runs `next build`, which mints a fresh build id — so the
next `make image` produced a *different image from an unchanged tree*. Confirmed by mutation, both
directions: with the `.dockerignore` entries in place, appending a byte to
`app/tsconfig.tsbuildinfo` leaves `COPY app ./app` `CACHED` and `.Size` byte-identical; with them
removed, the same append re-runs the stage and changes `.Size`. **No delta is quoted for that
second half on purpose** — it is whatever two `next build` runs happened to differ by, so it is a
property of one pair of builds and re-measuring it yields a different number, not a broken rule.

**`**/__pycache__` joins them for the first reason, and only became load-bearing when the
`warehouse` stage grew its `COPY pipeline ./pipeline`.** Before that, `pipeline/` sat in the
context and no instruction read it, so whether this host had run pytest changed nothing. It now
decides that layer's digest, which is the same host-dependence the two entries above exist to
remove — one level down, in a builder, where the cost is a spuriously busted build cache rather
than a different image. Nothing in the image reads a `.pyc`; `python -m` recompiles.

**`app/smoke.sh` is `.dockerignore`d too, and it is TRACKED — the second reason a file leaves the
context is that the build does not need it.** The gate script runs on the *host* in both modes
(container mode drives the container from outside; the image never contains it) and `next build`
never reads it, but it lives under `app/`, so every edit to it invalidated `COPY app ./app`, re-ran
`next build` and minted a fresh build id. That is how the `.Size` figure below went stale one commit
after being measured — by a **comment-only** edit to `app/smoke.sh`, which is as small as a change
to this file gets.

Confirmed by mutation, both directions, **with `BUILD_SHA` pinned to the same value in all three
builds** so the only variable is the ignore entry: with it in place, appending a comment to
`app/smoke.sh` leaves `.Size` byte-identical *and* the `RootFS.Layers` digest list identical; with it
removed, the same append changes the layer list and moves `.Size`. No delta is quoted for that
second half, for the same reason as the paragraph above. Anything else under `app/` that only the
host or CI reads belongs here too.

**Pinning `BUILD_SHA` for that mutant was not optional, and the reason is worth keeping:** `make
image` derives it from `git describe --always --dirty`, so *any* uncommitted edit — including one to
a file this very entry excludes — lengthens the identity string from 7 characters to 13 and moves
`.Size` by **18 bytes** with byte-identical layers. Unpinned, that 18 bytes would have read as the
ignore entry failing. Overriding it (`make image IMAGE_SHA=…`) is a measurement tool, never a build
step: the whole point of `--dirty` is that nobody can label a modified tree as the commit.

**`ARG BUILD_SHA` and its `ENV` go LAST in the `runtime` stage, below every `RUN` and `COPY`.** An
`ARG` is consumed where its `ENV` sits, and `BUILD_SHA` changes on every commit — declared at the
top of the stage it invalidated `npm ci --omit=dev` and all five `COPY`s beneath it, so a one-line
identity change re-installed the production deps and re-materialised the 96 MB `data/parquet`
layer. Measured before the move: `npm ci --omit=dev` re-ran (13.9 s), every subsequent `COPY`
re-ran, and `.Size` shifted 2,098 bytes between two commits with an identical tree. After: both
are `CACHED` across a `BUILD_SHA` change and `.Size` moves by **3 bytes** — the config blob alone,
with byte-identical layers. This is a deploy cost, not only a build one: a registry pulls the data
layer again for every commit whose layers did not actually change.

**Measured image size: ≈413 MB / 394 MiB** — `docker inspect upgauge:local --format='{{.Size}}'`
reports 412,715,491 bytes, cross-checked against `docker save upgauge:local | wc -c`
(412,995,560 bytes; the ~23 KB difference is tar-format overhead) and against the 13 layers in
`docker inspect --format '{{len .RootFS.Layers}}'`. Both figures come from **two consecutive builds
of the same commit that agreed exactly**, every step `CACHED` — a number that moves on a second
identical build is not worth writing down. **Quote ≈413 MB, not the byte count.** Every
run of the `build` stage mints a new `next build` id, so any real source change moves `.Size` by
kilobytes, and the baked identity moves it by the 3 bytes above; the exact figure is a property of
one build, not of this project, and is not a fixture. **It is also not what
`docker images --format '{{.Size}}' upgauge:local` reports** — that
printed `1.5GB` for the identical tag on the same host (Docker 29.6.2, containerd snapshotter),
and `docker history`'s per-instruction sizes for the same image sum to ~1.09 GB.

**Neither inflated figure is multi-stage discarding, and the proof is an image with nothing to
discard.** A plain, unmodified `node:24.19.0-slim` — no multi-stage build, no `COPY --from`, no
stage to throw away — shows the identical pattern: `docker inspect --format='{{.Size}}'` reports
**80,463,700 bytes** and `docker save node:24.19.0-slim | wc -c` reports **83,079,680 bytes** (the
two agree, exactly as `upgauge:local`'s own pair does), while `docker history --format
'{{.Size}}'` summed over its 5 layers reports **247,710,100 bytes — a ~3.08× inflation** and
`docker images` reports `331MB`. It is a general over-count in that accounting layer on this
containerd-snapshotter Docker (29.6.2), not a symptom of anything this Dockerfile does. **Use
`docker inspect`'s `.Size` or `docker save | wc -c` for any image's real size on this host; never
`docker images` or `docker history`.**

### Container smoke mode

`make image-smoke` runs `app/smoke.sh`'s served-build checks against the container `make image`
produces (`--read-only`, no tmpfs, per the finding just above), instead of against a `next
start` the script forked itself. `port_free_or_die` (`app/smoke.sh`'s own header, unchanged)
proves *"I started this server"*; it cannot prove *"this is the build under test,"* and in
container mode a container is **supposed** to hold the port — deleting the guard for this mode
would reopen the exact hole `port_free_or_die`/`kill_port` exist to close (an orphaned server
held `:3199` for 34 minutes across two runs; both reported `266 ok` against a build that was not
the one under test). So container mode keeps the guard **and** adds `assert_identity()`, the
positive check the guard never had: it reads `/api/health`'s `build.sha`/`build.warehouse` and
aborts *before any content check runs* if either disagrees with `SMOKE_EXPECT_SHA`/
`SMOKE_EXPECT_WAREHOUSE` — the two values `image-smoke` passes as the working tree's own short
SHA and `WAREHOUSE_TAG`. `assert_identity` reads through `mise exec -- node -p …`, never bare
`node`, with an explicit non-empty check on both values before the comparison — the same
silently-green failure shape this file's `next`-version guard fixed once already (`set -e` is
off and command substitution never propagates a child's exit status, so an absent `node` yields
`""` for both sides and `"" != ""` passes).

**Confirmed by mutation, both halves — against `app/smoke.sh` directly, not through `make
image-smoke`, and that "not through" is itself a finding.** `image-smoke`'s own recipe (above)
assigns `SMOKE_EXPECT_SHA="$(git rev-parse --short HEAD)"` as a shell prefix on the `./app/
smoke.sh` invocation, and a prefix assignment always wins over an inherited exported variable of
the same name for that one command — ordinary POSIX shell precedence, reproduced in isolation
with a two-line Makefile before trusting it against this one. So `SMOKE_MODE=container
SMOKE_EXPECT_SHA=deadbee make -s image-smoke` cannot inject a wrong expectation at all: the
recipe recomputes the real SHA and passes *that*, the comparison matches, and the run reports
`smoke: all checks passed` — silently proving nothing about `assert_identity`. That is a
property of the wrapper, not a bug in it: `make image-smoke` deliberately computes its own
ground truth rather than trusting a caller-supplied expectation, which is the correct shape for
the real use case (nobody should be able to launder a stale image past this gate by also
supplying the wrong expectation). The mutant therefore has to exercise `assert_identity` at the
layer that actually owns the comparison:

```
$ SMOKE_MODE=container SMOKE_IMAGE=upgauge:local SMOKE_EXPECT_SHA=deadbee ./app/smoke.sh
  FAIL the server on this port reports build 4170ac5, expected deadbee.
       Every check below would pass against a build that is not under test.
$ echo "exit=$?"
exit=1
```

Aborted before `==> checks` ever printed — no served-build check ran. Then, with the
`assert_identity "$BASE"` call itself deleted and the identical command re-run: `smoke: all
checks passed` — every served-build check green — against the same server whose identity
(`deadbee` expected, `4170ac5` actual) was never read at all — the defect the assertion exists to make impossible. Restored
immediately after; `git diff app/smoke.sh` empty against the committed version before
re-verifying `make image-smoke` clean.

**`WAREHOUSE_TAG` and `app/smoke.sh`'s dataset needles are ONE fixture — bump the pin in the same
commit that re-measures the needles.** The Makefile pins the tag for reproducibility, but
`make image-smoke` then runs dataset-month-specific checks against that pinned asset: the two
chart-window needles on `/route` and `/carrier`, the current year's asterisked tick and its
partial-year sentence on `/airport`, and the covered-range message an out-of-range `?y=` returns
(`app/smoke.sh`'s `check_dataset` call sites). **Those needle values are not quoted here, and must
not be** — every one of them moves when BTS publishes, and a copy written into prose rots silently
while the fixture itself moves on. When BTS publishes, `make ingest && make build` moves the local
database and those needles get re-measured, so **`make app-smoke` goes green while `make
image-smoke` goes red with no defect present** — it is still building from the previous pin.
Whoever meets that red beside a green host gate will reach for the needles, which is the wrong end.
Same rule as CLAUDE.md's "when a renamed value was the fixture for a transform, MOVE the fixture",
applied to this coupling; stated at the pin itself (`Makefile`, `WAREHOUSE_TAG`) as well as here.

**Two mechanisms hold the fixture together, and neither is a human remembering.** The bot is
`warehouse.yml`'s `bump-pin` job: it opens a PR moving the pin when the pin is behind, and does
**not** touch the needles. Only four of those (the partial-year sentence, the chart window, the
current-year asterisk, the covered range) follow from `max(year_month)`; the rest need the
warehouse queried through the rendered pages, so a rewriter that fixed the derivable four would
emit a PR that reads as re-measured and is not.

**The bot's guard is `!cancelled()` plus "a release with this tag exists", never "this run
published it" — and that difference is a permanent stall.** `classify` runs after the release is created and
can legitimately throw (a real upstream shape change is exactly when it should), which fails the
publish job and skips the bump. Every re-dispatch afterwards takes the already-published path, so
a flag meaning "this run created the release" is never set again: the release ships, the pin never
moves, and the only signal is a generic red. Keyed on existence instead, the next run repairs it —
which is why the job runs daily and mostly opens nothing, a checkout and a script rather than a
single chance per publish. `!cancelled()` rather than `always()`: the two differ only on a run a
human stopped on purpose, and opening a PR out of one is the overreach `scheduled-failure.yml`'s
own allow-list already refuses. Its failures stay loud (they redden "Warehouse", which
`scheduled-failure.yml` watches), and the accepted cost of that loudness is that a genuinely
broken bot also defers `image.yml`'s build until the next push to `main`. **Every network call
that can fail the job is retried** — five attempts, backoff, no sleep after the last — through the
one helper in `.github/scripts/gh_retry.sh`, so that a transient wobble is never what triggers it;
the two calls that are pure polish (assigning the PR, annotating a superseded one) are
`||`-tolerated instead. `git ls-remote` goes through that helper too, and for a second reason:
`--exit-code` returns 2 for "no such branch" and 128 for a transport failure, and the obvious
`if git ls-remote …; then` reads both as "absent". The gate is
`image-contract.yml`, which runs `make image-smoke` **with nothing overridden** — the committed
pin, the needles at their default — on any PR touching either half. That is the only invocation
that can see the coupling: `image.yml` also runs `make image-smoke`, but resolves the newest
published release and passes `SMOKE_DATASET_PINNED=0`, so both halves are absent from it by
construction, and correctly so (a production image is built from the newest release, which the
committed needles trail between a publish and its bump PR merging). Neither `WAREHOUSE_TAG` nor
`SMOKE_DATASET_PINNED` may appear in the gate's command **or in an `env:` block at any scope**:
`WAREHOUSE_TAG ?=` is a conditional assignment, so an environment variable of that name wins over
the pin, and `app/smoke.sh` reads `${SMOKE_DATASET_PINNED:-1}`.

**The bump PR carries no `pull_request` checks, and the PR says so.** GitHub starts no workflow
runs from events created by `GITHUB_TOKEN` (the same rule that rules out `release: published` as a
trigger — see `image.yml`'s `on:` comment), so a PR the bot opens starts neither `ci.yml` nor the
gate. `workflow_dispatch` is the documented exception, and `bump-pin` uses it to run the gate
against its own branch; the PR body states plainly that `ci.yml` has not run and links the
branch-filtered runs. **A reader who merges on a green-looking PR with no checks is the failure
this caveat exists to prevent.** Setting a `BUMP_PIN_TOKEN` secret removes it — the job already
reads `secrets.BUMP_PIN_TOKEN || github.token`, so the PR would be authored by a real account and
every workflow would fire normally. The repo grants no such secret today and nothing requires one.

**`/api/health` carries its own served-build checks, in both modes** — exactly
`cache-control: no-store`, and no `s-maxage=2592000`. It was the readiness probe and the identity
source and had no check of its own: the probe reads only *whether* it answered, `assert_identity`
reads only `build.sha`/`build.warehouse` out of the body. **Its status code is asserted by the
readiness guard, not by a `check`** — a third check (`health: 200 on a healthy build`) was added
alongside these two and removed in the same review round, because it sat *after* a guard that
already `exit 1`s unless the code is exactly 200: it could never be red, and it inflated both
published counts by one. The guard is the stronger form regardless — it aborts rather than letting a
degraded server report a mass of consequential failures with one cause (**no count is quoted for
that**: it is a property of one broken build, exactly like the `.Size` delta two sections above, and
the argument is the ratio of noise to cause) — and it has been red by name twice, at HTTP 000 and
HTTP 503. `assert_identity` would not stop such a run either: it reads `build.sha`/`build.warehouse`,
which a degraded 503 body still carries — identity and health are separate questions, and that is
correct. `no-store` is the property that justifies
this route being one of the two served routes `QUERY_ROWS` deliberately does not declare (the pinned
`NOT_OURS` set in `canonicalQuery.test.ts`), and nothing verified it on a served response — that
pinned set holds only the declaration, and `api/health/route.test.ts` calls `GET()` directly. Both
would stay green if a Next upgrade, or a sweep giving this route a row and a proxy cache branch, put
the project's 30-day `s-maxage` on this endpoint, which
would pin `{"status":"ok"}` in a shared CDN for a month in front of a degraded container. The
negative check is not redundant with the positive one: a response carrying *two* `Cache-Control`
values still contains `cache-control: no-store`.

**Three sections of `app/smoke.sh` are skipped under `SMOKE_MODE=container`** — the three gap
checks, each of which starts its own short-lived `next start` against a deliberately-broken
*copy* of the database. They test page and proxy behaviour against a broken catalog, nothing the
container contributes, and containerising them would triple image builds for zero new coverage.
The skip is **printed**, immediately before the pass/fail tally, never silent — reporting a
narrower count as though it were the full one is the same dishonesty as a stale build passing
every check, one level up. `make app-smoke` (host mode) runs all three; `make image-smoke` does
not, and adds one check host mode cannot run (§ The Dockerfile, the artifact-level toolchain
probe) — so neither mode's check set contains the other's, and **both** narrowings are printed,
one per mode. **The two totals are not written here.** `pipeline/gatecounts.py` states that the
smoke counts are deliberately not generated — only a real `next build` plus a served port
produces them — so they are hand-maintained, and a second hand-maintained copy is one that goes
stale silently. CLAUDE.md's gates table is the one place they live.

**One existing check needed a container-specific path, not a skip: the "ONE `DuckDBInstance`"
handle count** (§ "One `DuckDBInstance` per process", below). Its host-mode form walks the local process tree with
`pgrep` and reads `/proc/<pid>/fd` directly — valid because `smoke.sh` and `next start` share a
PID namespace on the host. That does not hold for a container under **Docker Desktop**:
`docker inspect --format '{{.State.Pid}}'` reports a PID in the *daemon's* own PID namespace,
which measurably does not exist in the host's `/proc` at all (`docker info` reports
`Operating System: Docker Desktop` — its own Linux VM, not this host) — a namespace mismatch,
not a permission error, and true of Docker Desktop on any platform, not this one machine.
`docker exec upgauge-smoke sh -c '…'` sidesteps it: it always runs inside the *container's own*
namespaces regardless of daemon topology, and PID-namespace isolation alone limits `/proc` there
to this container's own processes, so no `pgrep` is needed either (`node:*-slim` ships no
`procps`).

### The portability test itself

`make portability` is the **negative** half: it breaks the WORKDIR/data-colocation contract three
ways and asserts the *distinct* signature each break produces. The **positive** half is
`make image-smoke` — the served-build checks against the real container, `--read-only`, no tmpfs
(§ above) — which is host mode's total **less** exactly the checks inside the three host-only gap
sections and **plus** the one check only a container can answer, the artifact-level toolchain
probe (§ The Dockerfile). One derivation, three terms; the two modes are overlapping sets, not
nested ones, and each prints the term it is missing. Both totals live in CLAUDE.md's gates table
and are not restated here.

**The contract is defended at four layers, and the failures are not interchangeable.** One shared
"it 500s" assertion would pass for all of them and therefore prove none:

| break | layer it fails at | observed |
|---|---|---|
| a mis-packed warehouse tarball | image build | `docker build` exits 1 at the `warehouse` stage's `test` assertions (§ The Dockerfile) — never reaches `docker run` |
| `data/parquet/` shadowed, database present | Parquet read | server listens, `/api/health` **503**, every route **500** |
| wrong `WORKDIR`, image `CMD` | `exec` | container **exits 1** in under a second; nothing ever listens |
| wrong `WORKDIR`, absolute entrypoint | database open | server listens, `/api/health` **503**, every route **500** |

**Negative 1 — `--mount type=tmpfs,destination=/srv/upgauge/data/parquet`.** The catalog opens
(it is views over relative paths and carries almost no data of its own); every query then fails:

```
/api/health status=503
/api/health body={"status":"degraded","build":{…},"data":{"asOf":null,"missing":[],
                  "error":"IO Error: No files found that match the pattern \"data/parquet/t100_segment/**/*.parquet\""}}
/explore    status=500
⨯ [Error: IO Error: No files found that match the pattern "data/parquet/t100_segment/**/*.parquet"]
```
(`data` wrapped across two lines for width; it is one object in the response.)

(`build` is elided in both bodies above and below: it carries the working tree's own short SHA, so
quoting it here would go stale on the next commit. `image-smoke`'s `assert_identity` is what checks
that field, against a value it computes rather than one written down.)

All eight paths the healthy container serves at 200 return **500** here — `/`, `/explore`, the
four entity pages, `/watch`, `/sitemap.xml` — so not even a "looks alive" surface survives. Why
cwd is what decides this: [pipeline.md § Views cannot take bound
parameters](pipeline.md#views-cannot-take-bound-parameters--so-cwd-is-load-bearing).

**`missing` is `[]`, and that is the finding.** The healthcheck's `(object, column)` manifest is
**blind** to this break by construction — `duckdb_columns()` answers out of the catalog and never
reads a Parquet file, so every required object and column is genuinely present. The 503 comes from
the `asOf` clause alone. Confirmed by mutation: with `stamp !== null` dropped from
`healthReport()`'s status expression and the image rebuilt, negative 1 returns
**`200 {"status":"ok"}` while `/explore` still returns 500** — a container Docker's `HEALTHCHECK`
and any load balancer would keep sending traffic to. So `portability` asserts the 503, the
`asOf:null` **and** the `missing:[]`; the last of those pins *which* clause is load-bearing rather
than detecting the break, and if the manifest ever does see this break, that is an improvement and
this section and the assertion move in the same commit.

**`data.error` names the cause, and this is the break that needs it most.** `asOf: null` with an
empty `missing[]` says *that* the data layer is unreadable without saying *what happened* — and an
unmounted data volume is both the most likely container break and the one this whole section is
about. The freshness probe's own message is therefore carried verbatim in `data.error` (it was
swallowed by a bare `catch {}` until this review), which is exactly the trip to `docker logs` the
endpoint exists to remove. It is a **separate field from `missing`, deliberately**: the catalog
probe's message goes in `missing` (negative 3 below), so the two breaks — catalog unopenable vs.
Parquet unreadable — stay distinguishable from the health body alone. `portability` asserts
`"error":"IO Error` here; mutant, measured: restore the bare `catch {}`, rebuild the image, and that
assertion is the **only** one of negative 1's six that goes red (the 503, the `asOf:null`, the
`missing:[]`, `/explore`'s 500 and the log line all stay green — none of them can see the
difference).

**Negative 2 — `docker run -w /tmp`.** The `CMD` is a **relative** path
(`app/node_modules/.bin/next`), so a wrong working directory stops the container before it can
listen instead of bringing up a server that answers every request from the wrong place:

```
exit code   =1
/explore    status=000
Error: Cannot find module '/tmp/app/node_modules/.bin/next'
```

**Keep `CMD` relative.** Rewriting it to an absolute path turns this hard start failure into a
running server serving 500s off a wrong cwd — strictly worse, and precisely why negative 3 has to
override the entrypoint to reproduce that shape at all.

The mechanism runs through the base image, worth knowing before editing either end of it:
`node:26.15.0-slim` sets `ENTRYPOINT ["docker-entrypoint.sh"]`, and that script falls back to
`exec node "$@"` whenever `command -v "$1"` finds nothing — which is what a relative path from the
wrong cwd is. The error therefore arrives from node's module resolver, not from `execve`. Give
`--entrypoint` that same relative path and it fails one step earlier, in `runc`:
`exec: "app/node_modules/.bin/next": stat app/node_modules/.bin/next: no such file or directory`.

This case is also the one that must run **without `--rm`**: the container is gone within a second,
and `docker logs` against an `--rm` container that has already exited reports `No such container`
— the evidence deletes itself, which is why the first attempt at this case observed nothing at
all. Keep it, then `timeout 30 docker wait`: a `docker wait` that *times out* **is** the failure
(a server came up), where a bare `docker wait` would hang forever in exactly that case.

**Negative 3 — `-w /tmp` plus `--entrypoint /srv/upgauge/app/node_modules/.bin/next`.** An
absolute entrypoint leaves `process.cwd()` at `/tmp`, so `db.ts`'s `ROOT` resolves there and the
failure lands *earlier* than negative 1's — at the open, before any query:

```
/api/health status=503
/api/health body={"status":"degraded",…,"data":{"asOf":null,"missing":["catalog probe failed: IO Error: Cannot open database \"/tmp/upgauge.duckdb\" in read-only mode: database does not exist"]}}
/explore    status=500
```

`missing` names this cause and `error` names negative 1's, which is what keeps the two breaks
distinguishable in production from the health body alone — the reason `healthReport()` reports each
probe's own error text instead of a boolean, in the field belonging to that probe. `missing` here
is a one-element list holding a *message*, not an object name: that is how a catalog probe that
could not even open the database reports, and it is why negative 1 must not push its message there
too.

**Mutants run — each break removed, the named assertions confirmed red, `make` exit 2:**

| mutant | result |
|---|---|
| negative 1's tmpfs mount removed | health **200 `ok`**, `/explore` **200**, no log line — 4 of its 5 assertions red (measured when negative 1 had five; `data.error` is the sixth, added later and mutant-checked in its own row below) |
| negative 2's `-w /tmp` corrected | container still up at 30 s, `/explore` **200** — all 4 assertions red |
| negative 3's `-w /tmp` removed | health **200 `ok`**, `/explore` **200** — all 3 assertions red |
| `healthReport()`'s `stamp !== null` dropped, image rebuilt | negative 1's *status* assertion red (**200** while `/explore` returned 500); its `asOf:null` body assertion stayed **green**, because the body still carried the null — the **status mapping** is what that first assertion owns, and only it |
| `healthReport()`'s `asOf` catch reduced to a bare `catch {}`, image rebuilt | negative 1's **`data.error` assertion red, and nothing else** — body `{"asOf":null,"missing":[]}`, still 503, `/explore` still 500, log line still present. A 503 that names no cause is invisible to every other assertion in the case |

`missing:[]` stayed green under the first mutant, as it must: it is equally true of a healthy
container. That is the difference between pinning a mechanism and detecting a break, and its FAIL
text says which it is.

Nothing here runs `--read-only`, deliberately: each negative isolates exactly one variable, and a
second difference would leave a red ambiguous between the break under test and the read-only root.
`--read-only`'s own proof is `image-smoke`'s, where every check runs under it.

## What `proxy.ts` owns

`app/src/proxy.ts` does **three** jobs, and each of them has already shipped broken once by
being invisible to whoever added a route:

| Job | Mechanism | Read the section |
|---|---|---|
| Raw query string → the app | `x-upgauge-raw-query` request header (`lib/rawQuery.ts`) | *load-bearing*, below |
| Request pathname → the app | `x-upgauge-path` request header (`lib/rawPath.ts`) | *the pathname header*, below |
| The project `Cache-Control` | Set on the proxy's own response | *Cache-Control lives here*, below |

> **Adding a route? Declare it in `QUERY_ROWS` (`lib/canonicalQuery.ts`), or the proxy treats it
> as not its own.** `config.matcher` is `/:path*`, so the proxy runs on every request and sets both
> headers before anything else; a path no row declares returns straight after the `RSC` guard with
> those two headers and nothing more — no canonical-query gate, no `Cache-Control`, no database.
>
> **Running on every request costs a static asset about 0.2 ms at the origin**, measured 2026-09-16
> on Next 16.3.5, not assumed. In process, `proxy()` on one `new
> NextRequest("http://localhost/_next/static/chunks/app.js")` (the not-ours return) has a median of
> **4.1 µs** a call over 10,000 calls after 1,000 warm-up (three runs: 4.11, 4.12, 4.24 µs; a
> throwaway test file run with `npx vitest run --root app --dir <scratch>`). Served (`next start app
> -p <port>`, one build per matcher), the CSS chunk `/airport/BET` links, fetched 2,000 times in
> sequence over keep-alive from one Node `fetch` loop with the first 200 discarded, has a p50 of
> **2.67 ms** (p95 3.16) under `/:path*` against **2.47 ms** (p95 2.85–2.88) from the same tree
> built with the page-only 17-entry matcher — 8% slower, the same in two alternating build-and-serve
> rounds (2.669 against 2.465, 2.668 against 2.472). The proxy's own work measures 4 µs of that;
> the rest is Next invoking a proxy at all. It is the price of an unforgeable path header, and it is paid.
>
> `canonicalQuery.test.ts` reads the `app/src/app` tree and fails when a route file has no row and
> is not in its pinned `NOT_OURS` set (`/api/health` and `/favicon.ico`, each with its reason). It
> models `page`, `route`, `opengraph-image`, `sitemap` and `robots` in any of Next's four code
> extensions, plus `favicon.ico`, and THROWS, naming the file, on the other route and metadata file
> conventions Next documents (`twitter-image`, `icon`, `apple-icon`, `manifest`, a static
> `sitemap.xml`/`robots.txt`/`opengraph-image.png`, a numbered variant), on a
> `generateSitemaps`/`generateImageMetadata` export, and on a private, group, parallel, catch-all or
> optional catch-all folder. Without the throw, a `twitter-image.tsx` beside a card would be silently
> not ours and ship `ImageResponse`'s own `public, max-age=0, must-revalidate`.
> What that test cannot see is a declared route whose `Cache-Control` no branch decides: it builds,
> serves, typechecks, passes its unit tests, and looks correct in a browser. `/route/<pair>`
> shipped `private, no-cache, no-store, max-age=0, must-revalidate` because the proxy never decided
> its header, and every gate stayed green.
>
> **Three things per page, and all three are load-bearing:** a `QUERY_ROWS` row, a cacheability
> answer (a row in `ENTITY_ROUTES` if the slug is the page's ONLY cacheability input, its own
> `if` branch otherwise — see below), and *both* a header assertion and a `no-store` assertion
> in `app/smoke.sh`.
> **Every route under `app/src/app` but the `NOT_OURS` pair is declared**: `/`, `/explore`,
> `/explore/filter/:dim`, `/api/pivot`, the four entity pages
> (`/route/:pair`, `/airport/:code`, `/carrier/:code`, `/aircraft/:name`), those four pages'
> `opengraph-image` children (§ The OG cards, below), `/search`,
> `/sitemap.xml`, `/robots.txt`, `/watch` and `/watch/:preset`. The four entity pages, their four
> card routes, `/watch/:preset` and `/explore/filter/:dim` are dynamic segments; the rest are exact
> paths with no per-slug resolution.
> The rule is the same for all of them: a declared route no branch answers gets
> no `Cache-Control` from this file at all, which for `/search` happens to be harmless (Next's
> own `no-store` for `dynamic = "force-dynamic"` covers the gap) but for `/sitemap.xml` and
> `/robots.txt` is not — neither sets its own header the way `/api/pivot`'s route handler does,
> so either one without its branch ships with literally no shared-cache header, forever,
> not merely mis-cached. `/search` gets `no-store` **unconditionally** (`q` is an unbounded,
> attacker-chosen string, and there is no proxy-side resolution that would make caching any of
> it safe — see `proxy.ts`'s own doc comment on that branch); `/sitemap.xml` and `/robots.txt`
> get the project's 30-day value outright, since both are built from the same catalog queries
> regardless of who's asking and carry none of an entity page's per-request resolution risk.
>
> **`/watch/:preset` is a dynamic segment, the same shape an `ENTITY_ROUTES` entry has, but it
> deliberately has
> no `ENTITY_ROUTES` row:** `resolveRoutePair`/`resolveAirportCode`/`resolveCarrier`/
> `resolveAircraftSlug` each resolve an id against the warehouse, where a preset slug resolves
> against `presetBySlug()`, a lookup into the fixed, four-entry `PRESETS` registry
> (`lib/watch.ts`) — no query at all. That is why `/watch`'s cacheability rule in `proxy.ts` is
> written as its own `if` branch rather than an `ENTITY_ROUTES` row: **the allow-list
> (`presetBySlug(slug) !== null`, or the bare `/watch` path which has no slug to fail) answers
> "is this a well-formed, known page" for free, but does NOT answer "is it safe to cache" —
> every preset page still runs a live `mart_route_health` query, so the branch also gates on
> `isDataLayerHealthy()`, the same probe `/explore` and `/sitemap.xml`/`/robots.txt` use.**
> Skipping that probe because the slug set is static is exactly the mistake `/sitemap.xml` made
> once already (§ "The gap" below, fix wave F4) — "it takes no user input" was true there too,
> and it still 500ed under a 30-day public cache. Declining the cache when the probe fails costs
> a cache miss; skipping the probe costs a 500 pinned in a shared cache for up to an hour
> (`HTML_CACHE`'s window, since `/watch` reads live warehouse state the way `/explore` does, not
> a fixed catalog query the way `/sitemap.xml`/`/robots.txt` do). An unknown preset — `known`
> false — is `no-store` regardless of the probe, same as every other 404 in this file.
>
> **`/explore/filter/:dim` (epic #6) is the fifth carve-out, and its cacheability takes TWO
> inputs**: the permalink must decode AND the slug must name a dimension *filterable at that
> query's grain*. `filterListVerdict` is the branch, sitting beside `isExploreCacheable` and
> AND-ing `filterableDimensions(allowlist, query.grain)` onto the decode. It answers with ONE
> resolution and three allow-listed outcomes — `cacheable`, `notFound`, `unknown` — because a
> boolean's `false` covers three different situations here and only one of them is a 404: a
> permalink that does not decode renders `<UnreadableQuery>` as a **200**, and `loadAllowlist()`
> throwing is a database outage. Neither half alone is the rule.
> A `groupableDimensions` test would `no-store` `endpoint_airport_id`, which is `filter_only` and
> is a legitimate value list; a bare `allowlist.dims.has(dim)` would long-cache
> `/explore/filter/aircraft_type` at `k=route`, a page that 404s because T-100 files no aircraft
> type on a route-grain row. Both are the "cacheability is an AND of two allow-lists, never a
> negation" rule the `/airport` and `/carrier` branches already state. The route runs a live
> pivot after the header is committed, so it joins § "The gap" below rather than closing it.
>
> **A route can be *structurally* wrong — missing a required page-level export, not merely a
> `QUERY_ROWS` row — and stay invisible to every gate but one.** `app/src/app/sitemap.ts` and
> `app/src/app/robots.ts` carry `export const dynamic = "force-dynamic"`, the same export every
> other DB-touching route has. Without it Next tries to prerender them at `next build` time, and
> `next build` runs with `cwd` wherever the build tool started it (`npm --prefix app run build`,
> every documented entry point's exact command, changes `cwd` to `app/` before invoking the real
> `next build`), not the repo root `db.ts`'s `UPGAUGE_ROOT` contract assumes. The failure is
> `IO Error: Cannot open database ".../app/upgauge.duckdb" ... database does not exist`, and the
> only gate that can see it is `make app-smoke` — the sole one that runs a real `next build`.
> That is the whole argument for treating a served-build pass as a first-class deliverable
> rather than a nice-to-have at the end.

### What omitting a `QUERY_ROWS` row costs

A route file with no row fails `canonicalQuery.test.ts` before anything ships, unless the same diff
adds it to the pinned `NOT_OURS` set — the one-line edit that set is pinned against. Past that test,
the route is simply not the proxy's. It still receives both headers, so no `not-found.tsx` throws
`MissingRawPathError` and no page throws `MissingRawQueryError`; nothing else runs for it. Its query
is never canonicalized, its `Cache-Control` is whatever Next emits on its own (for a
`force-dynamic` page, `private, no-cache, no-store, max-age=0, must-revalidate`), and no branch
resolves its 404 verdict, so `notFoundRewrite()` never fires and every 404 on it ships the empty
`__next_error__` shell (§ A 404's body reaches the served HTML only through the proxy's
`/_not-found` rewrite). The status stays 404 through all of that, which is why the served-build
half of this is `app/smoke.sh`'s per-page header, rendered-404-body and canonical-redirect checks,
never its 404 status checks.
Measured 2026-09-16 by deleting the `/airport/:code` row and serving the build: every check
expecting `HTML_CACHE` on an `/airport` page went red (the 200, the 308, `?y=2019` twice, `GUM`,
and the gap check's `HTML_CACHE` on a 500), as did all three `check_rendered_404 "airport"` checks
and the five `/airport/ORD` canonical-query redirect checks. Both 404 status checks, every
`no-store` and never-long-cached check on the page, and all four 404-sentence checks stayed green —
the sentences ride in the flight payload of the empty shell.

## `proxy.ts` is load-bearing — both query entry points break without it

**`app/src/proxy.ts` and `next.config.ts`'s `skipProxyUrlNormalize: true` are one mechanism,
and neither works alone.** They are a deploy requirement, not an optimisation: without them
*every* filtered query fails on both `/explore` and `/api/pivot`.

Next normalizes the incoming request URL by round-tripping the query string through
form-encoding before either a page or a route handler sees it. Measured directly:

| Source | `f=k:a%2Cb,c` becomes |
|---|---|
| `new URL(raw).search` | `f=k:a%2Cb,c` — correct |
| `URLSearchParams.toString()` (what Next applies) | `f=k%3Aa%2Cb%2Cc` |

The structural `:` becomes `%3A`, and — the fatal part — the **structural comma and the
percent-encoded data comma collapse into the same bytes**, so a value that legally contains a
`,` becomes indistinguishable from two values. This is unrecoverable after the fact; no
amount of re-decoding downstream can undo it.

Measured against a running production server before the fix: every filtered query returned
`malformed filter 'origin_state%3AOR'` — including ones with **no reserved characters at
all**. `/api/pivot` was affected exactly as much as `/explore`; its
`new URL(request.url).search` is normalized too.

The fix: `skipProxyUrlNormalize` keeps `request.url` untouched inside `proxy.ts`, which copies
it into the `x-upgauge-raw-query` request header (`app/src/lib/rawQuery.ts`); both entry
points read that header and nothing else. A page can never use `searchParams` for this — Next
has already percent-decoded those, which loses the same distinction.

Portability is unaffected, and in fact improved: Next 16 deprecated `middleware` in favour of
`proxy`, and its docs are explicit that **"the `edge` runtime is NOT supported in `proxy`. The
`proxy` runtime is `nodejs`, and it cannot be configured"** — so this cannot pull in a
provider-specific edge runtime, and the platform-support table lists a plain Node.js server as
supported. It is ordinary Node code in the container.

If the header is absent the app **fails loudly** rather than guessing: `/api/pivot` returns a
generic 500 (the message never reaches the client) and `/explore` throws
`MissingRawQueryError`, naming the header and the file to check. There is deliberately no
fallback to reconstructing the string from `searchParams` — that path is exact for most inputs
and silently wrong for the rest, which is the failure mode this project refuses everywhere
else.

**No unit test can catch a regression here.** The tests never construct a `NextRequest` and
never cross Next's normalization; both times this bug appeared it was found only by building,
serving, and curling. See [pipeline.md](pipeline.md) on the missing `app-smoke` gate.

## The pathname header — how a `not-found.js` names what was requested

`proxy.ts` sets a second request header, `x-upgauge-path` (`app/src/lib/rawPath.ts`), carrying
the request's pathname. Unlike the raw-query header, nothing is being rescued from Next's URL
normalization here. It exists because **Next's `not-found.js` convention accepts no props**
(`node_modules/next/dist/docs/.../file-conventions/not-found.md:131`) and gets no route
params, so `app/route/[pair]/not-found.tsx` has no framework channel telling it which slug
failed — and `notFound()` takes no argument, so `page.tsx` cannot pass its resolution either.

The same docs (`:181`) point at a Client Component reading `usePathname()`. That shape is
rejected here: it names only the *pair*, where four doc sites
promise a 404 **naming the offending code**, and because it put the one value the page's whole
message depends on behind a client boundary that no server test and no `curl` can observe:
`usePathname()` returning null would have degraded the page to a generic sentence with every
gate green. That is this branch's signature failure class.

The same file's Data Fetching example (`:135-152`) shows an `async not-found.tsx` calling
`headers()`. So the pathname arrives server-side, `not-found.tsx` re-runs `resolveRoutePair()`
against it, and renders that function's own `reason` — `unknown airport code 'ZZZZ'`, or
`'LHR' is a recognized airport code, but this dataset is domestic-only …`. Absent header →
`MissingRawPathError`, same fail-loud discipline as `MissingRawQueryError`, no fallback.

`app/smoke.sh` asserts the *rendered sentence*, not just the 404 status, and asserts each
case's phrase together with the **absence** of a sibling case's phrase — a single generic
sentence enumerating all the causes would satisfy any lone positive check, and that sentence
is precisely what shipped before.

**Six 404 views depend on this header** (`/route`, `/airport`, `/carrier`, `/aircraft`,
`/watch/:preset`, `/explore/filter/:dim`), each re-running its own resolver against the pathname.
The proxy sets it on every request, so while `proxy.ts` is deployed none of them can find it
absent, and `MissingRawPathError` means exactly that the proxy did not run. The `/aircraft` one does the most with it: it catches
`AmbiguousCodeError`, resolves both colliding BTS codes to their full designations, and renders
each with an Explorer permalink.

### A 404's body reaches the served HTML only through the proxy's `/_not-found` rewrite

**`notFound()` thrown from a rendered page cannot produce server HTML on this Next version.** The
throw is caught in `app-render.js`'s error path, which re-renders through `getErrorRSCPayload`,
whose seed markup is literally `createElement('html', {id:'__next_error__'},
createElement('head'), createElement('body'))` — an empty body by construction. The page's real
markup then exists only inside the streamed flight payload, so a visitor with JavaScript off gets
a blank page, and no status check and no header check can see it.

**A URL matching NO route does not have this problem.** Next reaches it with `res.statusCode`
already 404, so `app-render.js` takes `getRSCPayload` (`is404: res.statusCode === 404`) — the
normal path, through the root layout, into real HTML.

`proxy.ts` converts the first case into the second. It already resolves every entity before the
page runs — that is how it picks a `Cache-Control` — so when it has already determined the
request 404s it returns `notFoundRewrite()`, a `NextResponse.rewrite` to Next's own `/_not-found`
entry (`UNDERSCORE_NOT_FOUND_ROUTE`, `next/dist/shared/lib/entry-constants.js`, written out
rather than imported: a deep internal path with no public re-export). Six route families rewrite, at
**six call sites** — `grep -c "notFoundRewrite(request, headers)" app/src/proxy.ts` — carrying
**eight distinct 404 verdicts**: `/explore/filter/:dim` resolves an unknown dim and a wrong-grain
dim, `/aircraft/:name` resolves `notFound` and `ambiguous` (`is404Kind`'s two members), and the
other four families resolve one each. Measured on a served build, not inferred:

| Property | Through the rewrite | Why it is not free |
|---|---|---|
| status | **404** | It comes from the destination route, never the init: `NextResponse.rewrite` DROPS a `status` (`server/lib/router-utils/resolve-routes.js` re-routes on `x-middleware-rewrite` and does not carry the response's own status). That is why the destination must be `/_not-found` and not a page of ours rendering the same view |
| `Cache-Control` | **`no-store`** | Set on the rewrite response itself. It is a different object from the one the branches above mutate, so whatever they set never reaches the wire on this path |
| `x-upgauge-path` | **the ORIGINAL pathname** (`/carrier/ZZZ`, not `/_not-found`) | Carried by `{ request: { headers } }`, which is the only channel the root not-found has for knowing which slug was asked for — `not-found.js` accepts no props and gets no route params |
| body | the family's own view, in the emitted HTML | `<h1>Carrier not found</h1>` and the `class="asof"` badge, in the document rather than only in the payload |

`app/src/app/not-found.tsx` is the boundary the rewrite lands on and **the only 404 view whose
body reaches the served HTML**; `lib/notFoundFamily.ts` owns the dispatch. That dispatch names a
family only for a pathname one entity reader accepts, and every reader takes exactly one non-empty
raw segment after its prefix — `carrierSlugFromPath("/carrier/DL/opengraph-image")` is null — so a
card path has no family. The four card routes deliberately do not rewrite at
all: an `opengraph-image.tsx` compiles to a route handler returning an `ImageResponse`, so a
crawler asking for a PNG would be handed an HTML document. A pathname the app does not route at
all (`/wp-login.php` and every other scanner probe) is `null`, and gets a **database-free** generic
view: a `dataAsOf()` there would put a DuckDB read on every probe that lands on it.

**The dispatch can trust the path header because the proxy sets it on every request.** Next deletes
every request header outside the middleware's override set
(`server/lib/router-utils/resolve-routes.js`), so wherever `proxy.ts` runs a forged `x-upgauge-path`
cannot survive its value — and `config.matcher` is `/:path*`, so it runs everywhere. A listed matcher
left the header on every other URL exactly as the client wrote it: measured on production against
the listed matcher on 2026-09-16, `curl -H 'x-upgauge-path: /carrier/ZZ' <base>/nope` answered
`<h1>Carrier not found</h1>` with a `DATA AS OF` badge — `dataAsOf()` + `resolveCarrier()` minted by
any client on any URL outside `deploy/cloudflare/rate-limit.json`'s prefixes, `/favicon.ico/x`,
`/api/nope`, `/carrier/DL/x` and `/watch/a/b` alike (#172). The status stayed 404 and React escaped
the echoed slug, so it was origin cost rather than a wrong answer or a disclosure. The price of the
fix is that every request, `/_next/static` included, runs `proxy()` as far as `isOurs()` — which is
why every `QUERY_ROWS` predicate must be total (§ One canonical key set per cacheable URL).

**This narrows the blank body rather than closing it, and the six segment `not-found.tsx` files
are not dead.** An RSC request is answered by `proxy.ts`'s `RSC` header guard, which returns
above every branch, so client-side navigation to a 404 URL still renders through the segment
boundary — and any `notFound()` the proxy did not predict still lands there with the empty shell.
So a 404 whose verdict is not reachable in `proxy.ts` ships blank.

**A body-substring grep cannot tell a rendered 404 from the shell**, because the flight payload is
a JSON transcript of the same markup. Measured on this build, `/carrier/ZZ` (9,517 bytes): the
bare string `Carrier not found` occurs THREE times — once as `<h1>Carrier not found</h1>` and
twice as `\"h1\",null,{\"children\":\"Carrier not found\"}` — and it occurs twice more in
`/carrier/dl`'s **308** body, which is not a 404 at all, so the bare form is not even
status-discriminating. `check_rendered_404` therefore asserts emitted bytes on every needle: the
angle brackets are the entire discriminator, and the badge is `class="asof"` against the payload's
`\"className\":\"asof\"`. `DATA AS OF` alone is unusable for a separate reason — React
separates the label from the interpolated month with a comment node (`DATA AS OF <!-- -->2026-05`).

That discipline is the whole gate, and the mutant is what says so. **Reverting `notFoundRewrite`
in `proxy.ts` alone puts exactly 24 checks red — every one of them a rendered-body needle — and
leaves every check that does not read emitted bytes green.** A gate built from status codes,
headers and body substrings alone certifies a completely blank 404.

## `Cache-Control` lives here, and it is status-blind by construction

CLAUDE.md used to state one blanket rule, *"every response gets `public, s-maxage=2592000,
stale-while-revalidate=86400`"* — since superseded by the split below, and CLAUDE.md itself now
says so. That value is applied in `proxy.ts`, on the proxy's own response — not in the pages.
`proxy.ts` applies that exact 30-day value only to `/api/pivot`'s own route
handler (untouched by this file) and to `/sitemap.xml` and `/robots.txt`
(`PROJECT_CACHE` in `proxy.ts`, set on this file's own response since neither metadata-route
export sets one itself); every HTML page route — `/explore` and the four entity pages —
gets the shorter `HTML_CACHE`, and `/search` gets `no-store` unconditionally (§ "The
gap" below has the measurement behind the `HTML_CACHE` split; `/search`'s reasoning is its own
branch in `proxy.ts`, not a variant of this one — an unbounded free-text `q` has no
well-formed-vs-not distinction to cache either side of). It has to be applied
here regardless of which value: `/explore` and `/route/<pair>` both export
`dynamic = "force-dynamic"` (their content depends on live warehouse state), so Next emits its
own `no-store` for the HTML, and every shared permalink — the growth mechanic — would hit
DuckDB with the CDN doing nothing. Setting it on the proxy response is what makes it stick
regardless of route segment config.

`/api/pivot` is deliberately excluded: its route handler sets its own header, `no-store` on
errors and the long cache on success, and overriding here would make every 400 publicly
cacheable for a month.

**A proxy cannot see the downstream status.** `NextResponse.next()` is a passthrough sentinel
created *before* the page runs, and a Server Component cannot set response headers, so "exempt
404s" — the rule `/api/pivot` gets for free in its handler — has no direct implementation on a
page route. The naive consequence shipped: a `/route/<pair>` 404 was pinned in a shared CDN
cache for 30 days. The dataset is rebuilt monthly, so `/route/XYZ-JFK` 404ing today because
`XYZ` has no `fct_segment_month` rows keeps 404ing for up to another 30 days *after* the
ingest that makes it real — `stale-while-revalidate` only applies once `s-maxage` has expired,
so the page cannot self-correct.

The rule that does have an implementation:

> **Cache-worthiness is not "did it return 200". It is "is this a well-formed, known entity",
> which the proxy *can* determine before the page runs.**

It applies to all four entity pages — a `slugFromPath` prefix reader plus a resolver, reached
either from an `ENTITY_ROUTES` row or, for the three pages that grew a second cacheability
input, from that page's own branch — and **the predicate is an allow-list of outcomes, which is
not a style preference:**

```ts
kind === "ok" || kind === "redirect"      // cacheable
```

`resolveAircraftSlug` has **four** outcomes, not three. `/aircraft/CE-180` resolves to
`ambiguous` — BTS codes `030` (CESSNA 180) and `031` (CESSNA 180A/B) share one `short_name`,
both really flew, and the page renders a 404 naming both. It is not `notFound`, so copying
a `!== "notFound"` shape — the obvious thing to do — would pin that 404 in a shared CDN cache for 30 days. An allow-list also fails
safe for the *next* outcome anyone adds: an unrecognized kind declines the cache, which costs a
cache miss instead of a month of a wrong answer.

**`redirect` is cacheable for all four.** A 308 target is derived from the slug alone — an
uppercasing, the alphabetical re-ordering of two airport codes, `dim_carrier`'s own spelling —
so it is exactly as stable as the 200 it points at and no ingest can invalidate it.

One asymmetry worth knowing before it looks like a bug: `resolveAirportCode` redirects on **case
before it looks anything up**, so `/airport/zzzz` gets a *long-cached* 308 to `/airport/ZZZZ`,
which then 404s `no-store`. That is correct rather than merely tolerable — `toUpperCase()` never
consults the dataset, so the redirect can never become the wrong answer, and the 404 that
follows is the response that has to stay uncached. `resolveCarrier` and `resolveAircraftSlug`
resolve first and redirect second, so they have no equivalent case.

**The cost side of that same fact, which is worth knowing on a project whose cost control *is*
the caching:** because the redirect precedes the lookup, *every* lower-case path under
`/airport/` mints a long-cached 308 — `/airport/aaaa`, `/airport/aaab`, and so on without bound.
A crawler walking random lower-case strings therefore creates an attacker-controllable family of
30-day CDN entries. Nothing is *wrong*: each response is correct, and each is the cheapest
response in the app (no DB work at all, § What the proxy's query actually costs). The other
three resolvers consult the dataset first, so an unknown slug there gets `no-store` regardless
of case and has no equivalent. **The edge rate limit caps the fill RATE here, never the size of
the family** — `/airport/` is inside its expression since #113 (§ What this does not close), so a
walk of this space is held to 1 req/s per IP, and 1 req/s is still 86,400 entries a day. What
bounds the cost is that each entry costs no database work at all and is served from the edge
thereafter. Recorded so nobody discovers the shape from a cache-fill graph, and so nobody reads
the rate limit as a bound on cardinality.

At most **one** resolution runs per request: every `slugFromPath` is a prefix test and the loop
breaks on the first match, so four entity pages cost what one did.

Two things this depends on, both established by building and serving rather than assumed:

- **DuckDB is reachable from inside `proxy.ts`.** Next 16 runs the proxy on the Node.js
  runtime and the `runtime` config option is not available there
  (`.../file-conventions/proxy.md:221-223`), so `lib/db.ts` works unchanged — confirmed by
  `make app-smoke`, which is the only evidence that counts for this class.
- **The proxy's resolution is advisory, never authoritative.** It is wrapped in a `try`
  returning `false`: a transient DuckDB failure inside a proxy would 500 a request the page
  might well have served, and declining to cache is the conservative outcome. The page runs
  its own resolution unguarded a moment later, so a real database failure still surfaces
  loudly.

Measured against a served production build. `make app-smoke` curls the `Cache-Control` on
every row below, and the status on every 308 and 404.

| URL | Status | `Cache-Control` | Why |
|---|---|---|---|
| `/explore?…` (well-formed) | 200 | `HTML_CACHE` (1hr) | `isDataLayerHealthy()` probe succeeded |
| `/search?q=PDX` | 307 | `no-store` | a live resolution, not a fixed URL — see below |
| `/search?q=LNY` | 200 | `no-store` | a collision, not a redirect — both candidates rendered |
| `/search?q=nonsense` | 200 | `no-store` | `no-store` is unconditional on this route, outcome-blind |
| `/sitemap.xml` · `/robots.txt` | 200 | `PROJECT_CACHE` (30d) | built from the same catalog queries regardless of caller |
| `/route/JFK-LAX` | 200 | long cache | known pair |
| `/route/LAX-JFK` | 308 | long cache | re-ordering, derived from the two codes |
| `/route/ZZZZ-LAX` · `/route/JFK-LHR` · `/route/LAX-LAX` | 404 | `no-store` | unknown code · non-domestic · self-route |
| `/airport/SEA` | 200 | long cache | fact-present airport |
| `/airport/sea` | 308 | long cache | `toUpperCase()`, no lookup involved |
| `/airport/ZZZZ` · `/airport/LHR` | 404 | `no-store` | unknown code · recognized but domestic-only |
| `/carrier/DL` | 200 | long cache | fact-present carrier |
| `/carrier/dl` | 308 | long cache | canonical is `dim_carrier`'s own spelling |
| `/carrier/ZZ` · `/carrier/PA` | 404 | `no-store` | not in the catalog · in it, never filed |
| `/aircraft/B737-8` · `/aircraft/A320-1-2` | 200 | long cache | fact-present type; the second exercises the slug transform |
| `/aircraft/a320-1-2` | 308 | long cache | to the **slug**, never to the unroutable `A320-1/2` |
| `/aircraft/NOPE-1` | 404 | `no-store` | unknown type |
| **`/aircraft/CE-180`** | **404** | **`no-store`** | **`ambiguous`, not `notFound` — the allow-list is for this row** |
| `/route/JFK-LAX/opengraph-image` | 200 | `HTML_CACHE` (1hr) | the card's own `image/png`, under the proxy's header rather than `ImageResponse`'s |
| `/carrier/DL/opengraph-image?083d…` | 200 | `HTML_CACHE` (1hr) | one 16-hex keyless chunk is the framework's own cache-buster (§ The OG cards) |
| `/route/ORD-LAX/opengraph-image` | 308 | `HTML_CACHE` (1hr) | the card follows its page's re-ordering, to `/route/LAX-ORD/opengraph-image` |
| `/route/ZZZZ-LAX/…` · `/airport/ZZZZ/…` · `/carrier/ZZ/…` | 404 | `no-store` | same `isCacheable` allow-list the pages use |
| **`/aircraft/CE-180/opengraph-image`** | **404** | **`no-store`** | **`ambiguous` — the card mirrors the page's allow-list line for line** |
| `/watch` | 200 | `HTML_CACHE` (1hr) | allow-list is unconditional (no slug to fail) — gate is the probe alone |
| `/watch/gauge` | 200 | `HTML_CACHE` (1hr) | known preset, `isDataLayerHealthy()` probe succeeded |
| `/watch/nope` | 404 | `no-store` | not one of the four `PRESETS` |
| `/airport/SEA?y=2019` | 200 | long cache | fact-present airport, `y` a real calendar year |
| `/airport/SEA?y=1999` | 200 | `no-store` | airport resolves fine, but `y` is outside the dataset's window |
| `/airport/SEA?y=nonsense` | 200 | `no-store` | same outcome as an out-of-range year — malformed is not a distinct case |

> **The three `/watch` rows are curled against a served build, not unit-only.** The
> distinction is kept because it
> is the general rule, not a fact about `/watch`: `proxy.test.ts` calls `proxy()` directly and
> never goes through Next's routing layer, so it **cannot tell whether the proxy ran for a request
> at all**, only what it answers when it does. Any new row in this table is unit-verified, not
> measured, until `app/smoke.sh` curls it against a real build.

**`/search`'s 307 is a deliberate departure from every 308 in this table, and it is `search.ts`'s
choice, not `proxy.ts`'s** — the redirect status is set by `redirect()` in
`app/src/app/search/page.tsx`, unrelated to the `Cache-Control` decision above it. Every other
redirect row here is a second spelling of one fixed URL, derived from the slug alone
(`toUpperCase()`, an id-to-code re-sort) and therefore exactly as permanently valid as the 200 it
targets — a browser caching that mapping forever is correct. `/search?q=PDX` redirecting to
`/airport/PDX` is a different kind of fact: it is *this month's* answer to a live query over
changing data, not a second spelling of a fixed thing, and a 308 is cached by the requesting
browser itself, independently of any CDN and for as long as that browser exists. If a future
carrier or aircraft rebuild ever made `PDX` ambiguous, every browser that had ever visited
`/search?q=PDX` under a 308 would keep redirecting to `/airport/PDX` forever, past the point
where that answer stopped being true — exactly the class of "a wrong permanent answer that no
`s-maxage` bounds" this table's `no-store` rows exist to avoid one layer up.

**Verified by mutation on a served build, because a `check_not` that cannot fire is worse than
no check** (this repo has shipped exactly one of those). Two mutants, each applied to
`proxy.ts` alone, `make app-smoke` run, then reverted:

| Mutant | Result |
|---|---|
| `isCacheable` → `kind !== "notFound"` | **exactly 2 red, both on `/aircraft/CE-180`**, everything else green — the bug, isolated |
| `isCacheable` → `return true` | 18 red: every `no-store` and every `s-maxage` absence check across all four entities |

The second is the proof that the absence checks are live rather than decorative; the
first is the proof that they are specific.

### The OG cards — a route handler, so the proxy's header lands on top of one it did not write

Each entity page has an `opengraph-image.tsx` child (`/route/:pair/opengraph-image` and its
three siblings), rendering the social-preview card on demand. They are the **first declared
routes that are not pages**: an `opengraph-image.tsx` compiles to a route handler, so there is no
`not-found.tsx` reading the pathname header on these paths and nothing for a 404 to rewrite to.
The cache decision applies in full, and it is why they are declared.

**`ImageResponse` ships its own `Cache-Control`, and the proxy overwrites it.** In a production
build it constructs the response with `public, max-age=0, must-revalidate`
(`next/dist/server/og/image-response.js`), which is uncacheable at a CDN — every crawler
re-fetch would reach the origin and pay a DuckDB query plus a rasterize. Measured on a served
build, the header on the wire is `public, s-maxage=3600, stale-while-revalidate=86400`: the
proxy's write wins, so its branch is load-bearing rather than decorative, and `app/smoke.sh`
asserts both the value that ships and the absence of the framework's.

**`HTML_CACHE`, not `PROJECT_CACHE`.** A card runs the same live warehouse reads its page does —
`dataAsOf()`, a `runPivot()` and `fetchAircraftMix()`, out of `lib/entityFacts.ts` by design, so
the card's numbers cannot disagree with the page's. That is exactly the per-request-resolution
risk `HTML_CACHE`'s shorter `s-maxage` exists to bound (§ The gap: the proxy commits a header
before the route runs, so a throw afterwards still ships whatever was chosen). `PROJECT_CACHE`
is for `/sitemap.xml` and `/robots.txt`, which run fixed catalog queries and carry none of it.

**The four rows are one loop, and `/airport` is in it.** What pulls `/airport` out of
`ENTITY_ROUTES` is its *page*'s `y=<year>` param, a second cacheability input the generic
`isCacheable(entity, slug)` has no slot for. A card takes no query, so the slug is its only
input and the generic shape fits: `OG_ROUTES` has all four. **The loop sits above the `/airport`
branch, and that order alone keeps no card out of it**: every entity slug reader takes exactly
one non-empty raw segment, so `airportSlugFromPath("/airport/ORD/opengraph-image")` is null in
either order. The order matters only if a reader also regresses to accepting a `/`, and the
mis-resolution that causes is not the obvious 404: `resolveAirportCode` uppercases before it
looks anything up, so a slug ending in lowercase `opengraph-image` comes back `redirect`, which is
*cacheable*. The discriminating fixture is `/airport/LHR/opengraph-image`, where the two branches
disagree; a real card cannot fail this way. Mutants run: the loop moved below the branch alone,
and the reader regression alone, each leave that fixture green; both together turn it red.

**The framework appends an unkeyed cache-buster, and the key gate admits it BY SHAPE.** Next
emits `og:image` as `…/route/JFK-LAX/opengraph-image?083d4242d9090de4` — a query chunk with **no
key and no `=`**, which is precisely the keyless axis § One canonical key set closes by
byte-equality. The value is `[contenthash]` over the route file's compiled content, one per
`opengraph-image.tsx` **file** and not per slug (measured: every `/route/…` card carries
`083d4242d9090de4` while `/airport`, `/carrier` and `/aircraft` carry three other values), so it
changes on any edit to that file and cannot be pinned as a literal in this repo or in a test.
The rule is therefore a shape: **one keyless chunk matching `/^[0-9a-f]{16}$/`, at most one, on
the four card rows and nowhere else.** Measured on a served build:

| request | status | `Cache-Control` |
|---|---|---|
| `…/opengraph-image?0123456789abcdef` | 200 | `HTML_CACHE` |
| `…/opengraph-image?0123456789abcde` (15 hex) | 307 | `no-store` → the bare URL |
| `…/opengraph-image?x=1` | 307 | `no-store` → the bare URL |
| `…/opengraph-image?0123456789abcdef&0123456789abcdef` | 200 | `no-store` — two spellings of one slot, so no canonical form to redirect to |

**Byte-equality alone would have 307ed the site's own `og:image`**, on all four entity pages at
once, while every unit test stayed green — a card would then cost two origin hits and depend on
each crawler following redirects. **`exempt` was rejected**: it means only "the proxy does not
redirect this path" (§ `/api/pivot` closes its own), and taking it here would have reopened the
whole `?x=1…N` family on four cacheable paths to buy one shape. What the shape does **not**
close is stated rather than implied — `16^16` strings match it, each a distinct CDN key on a
cacheable path. That is the same residual class as `f`'s value axis and is left to the same
place (§ What this does not close).

**`metadataBase` is a requirement, not a nicety.** Every card route emits a *relative* URL, and
`og:image` must be absolute for a crawler to fetch it, so `app/layout.tsx` sets
`metadataBase: new URL(BASE_URL)` from `UPGAUGE_BASE_URL` (§ Environment variables). Left at the
default, every page emits a card URL under `http://localhost:3000` — reachable from nowhere but
the box that rendered it, with nothing red anywhere.

**The cost this creates, and who bounds it.** One card URL per entity page — the four entity
families `/sitemap.xml` enumerates, less its `/watch` entries, which have no card — and
`dynamic = "force-dynamic"`
means the origin has no warm path: measured against a served build, repeating one card URL six
times cost 89–114 ms every time, and a card is 74–107 KB of PNG. The CDN is what makes that
survivable, which is the whole reason these four paths have a proxy cache branch — and since #83 the
edge rate limit reaches them too, matched by their entity prefix and, as a backstop, by
`ends_with(http.request.uri.path, "/opengraph-image")` (§ What this does not close).

### `y` on `/airport/:code` — a closed set, so validate it rather than blanket `no-store`

`/airport/<code>` takes a second query key, `y=<year>`, selecting one calendar year's
network map instead of the page's default trailing-12-month view. That is a **second
cacheability input** on top of the airport-slug resolution every other `ENTITY_ROUTES` row
already has — the proxy commits to a `Cache-Control` before the page runs, exactly as it does
for the slug, so `y` needs the identical treatment: decided in `proxy.ts`, before the response
leaves, never left to the page to discover after the fact.

**The `/search` parallel, stated explicitly, because it is the thing to reach for first and the
wrong answer here.** `/search`'s `q` is `no-store` **unconditionally** (the section above,
and `proxy.ts`'s own doc comment on that branch) because `q` is unbounded free text with no
set of correct answers to check a candidate against — there is no "is this well-formed"
question short of "never cache" that closes the cache-fill vector a crawler walking the query
space would open. `y` looks like the same shape (attacker-chosen, arrives on a page route,
mints a distinct shared-cache entry per value) but differs in the one respect that matters:
**its legitimate value set is CLOSED** — the calendar years this dataset actually covers, today
2015 through whatever year `dataAsOf()` falls in. A closed set is exactly what makes
*validating* the right answer instead of `/search`'s blanket refusal: `lib/year.ts`'s
`parseYear` rejects anything outside that set structurally, with **no database read at all**,
so a well-formed year stays exactly as cacheable as the airport page always was, and only a
malformed or out-of-range value pays the `no-store` cost `/search` pays on every request.

**`parseYear` is deliberately synchronous and cannot ask `dataAsOf()` directly** — that call is
async, and this function has to run on the request-hot proxy path before anything else does.
Its lower bound (`EARLIEST_YEAR = 2015`) is hardcoded, and states at year grain the same bound
`EARLIEST_MONTH = "2015-01"` states at month grain. **`EARLIEST_MONTH` has exactly one
declaration** (`app/src/lib/entityFacts.ts`); every page reads it by import, and
`entityFacts.test.ts` pins both that (a scan over `app/src`, with a vacuity guard) and the two
bounds' agreement. T-100's earliest ingested filing does not move the way the *latest* one does
with every rebuild, so there is nothing here for a future ingest to silently disagree with. Its
upper bound is `new Date().getUTCFullYear()` — wall-clock time, not a hardcoded `2026` —
because BTS files after the fact, so the dataset's `data_as_of` can never be ahead of the real
calendar; wall-clock time is therefore always at least as large as any year this dataset could
legitimately contain, and it advances on its own every January with no code change. The task
brief's own warning was explicit about the failure this avoids: a literal `2026` upper bound
would start rejecting a real, in-window year the moment `dataAsOf()` crossed it, and nothing
would fail loudly to say so.

**`proxy.ts` reads `y` off the same raw query string it already captures for `/explore`
(`RAW_QUERY_HEADER`'s source value, captured once per request), never off
`request.nextUrl.searchParams`** — the identical rule CLAUDE.md states for the Explorer
permalink, extended to every query key this file reads rather than only the one it was written
for. A bare four-digit year has no reserved characters to lose to Next's query normalization the
way a permalink filter's `,`/`:` do, but the fix that keeps `/explore` alive is "read the one
preserved raw string once per request," not "re-derive it per key only when a key happens to
carry delimiters." `app/airport/[code]/page.tsx` itself reads `y` off ordinary `searchParams`,
the same way `/search` reads `q` — that page-side read is a *different* concern (rendering,
after the proxy has already decided cacheability) and follows the precedent `SearchPage`'s own
doc comment states: a bare, delimiter-free value has nothing `searchParams`'s decoding could
corrupt.

**Cacheability is an AND of two allow-lists, never a negation** — `isCacheable(...)` must
return `true` (the airport slug resolves to `"ok"` or `"redirect"`, unchanged) **and**
`parseYear(y).kind !== "invalid"` (`"default"`, no `y` at all, and `"year"`, a real one, are the
two cacheable outcomes — the same "new outcome? decline by default" safety property
`isCacheable`'s own allow-list already has for a future third `ParsedYear` kind). `/airport` was
pulled back OUT of `proxy.ts`'s generic `ENTITY_ROUTES` table for this — the same reason
`/watch` was never IN it (above): the airport branch's cacheability question no longer fits the
table's one-resolver shape, so it is its own `if` branch, running before the loop and returning
early. Its `QUERY_ROWS` row (`/airport/:code`) is unchanged; only which mechanism answers for it
moved.

**An invalid `y` is a named error, never a silent fallback to the default view** — the identical
contract `/explore` already has for an invalid permalink. `/airport/SEA?y=1999` 200s (the
airport itself is fine) with `unknown year '1999' — this dataset covers 2015–2026`, stated on
the page and `no-store` on the response; it does not quietly render the trailing-12 default the
way a lesser implementation might reason "well, *some* view is safer than an error." That
reasoning is exactly the failure class CLAUDE.md's Explorer section and this file's own 404
rows both already refuse.

Mutant table (`lib/year.ts`, `proxy.ts`; task-9-brief.md Step 7 — run and reverted, `git status`
confirmed clean after each):

| # | Mutation | Test(s) reddened |
|---|---|---|
| 1 | `parseYear`'s range check removed (accepts any 4-digit string) | `year.test.ts`'s two boundary tests (`EARLIEST_YEAR - 1`, `"9999"`) **and** `proxy.test.ts`'s "declines to cache an airport page with an out-of-range year" |
| 2 | `/airport` branch in `proxy.ts` set to unconditional `no-store` | `proxy.test.ts`'s "still caches an airport page with a valid year" (**and** four other cache-positive airport tests, confirming the branch is live rather than a no-op) |
| 3 | `yearTrack` marks every year `partial: false` | `year.test.ts`'s "marks 2026 partial and 2025 complete" |

Mutant 1 is the pair the brief calls out by name: a `no-store`-everywhere implementation would
pass "declines to cache … out-of-range" *vacuously*, so mutant 2 — the other half — has to
redden independently for either result to mean anything. It does.

### The map filters on `/carrier/:code` and `/aircraft/:name` — the first query values that cost a query

`/carrier/<code>` takes `type=<aircraft slug>` and `/aircraft/<name>` takes `carrier=<code>`, each
filtering that page's network map to one entity (#106). Structurally this is the `y` case above: a
second cacheability input on top of the slug resolution, so both pages come **out** of
`ENTITY_ROUTES` into their own branches, and cacheability is an AND of two allow-lists. What is new
is the *kind* of second input, and it is the whole risk of the branch.

**The precedent named in the issue does not exist.** Issue #106 says the filter value "gets the
same treatment its path segment gets — resolved before the page runs", citing `y` and #87. Neither
resolves anything. `parseYear` (`lib/year.ts`) is `/^\d{4}$/` plus a numeric range, and that file's
header states the constraint outright: it "is deliberately synchronous and touches no database".
#87 reads a dimension's `valueType` off the already-loaded catalog (`render.ts`) and says so — "No
extra database query: `loadAllowlist()` is the probe the proxy already makes." Whether `B737-8`
names anything is a fact about the **warehouse**, which is precisely why `canonicalQuery.ts`
refuses to answer it (that module's own header: a key table is the wrong shape for a value). So
these are the first query keys on this site whose validation needs a database read on the proxy
path.

**The decision: resolve only when the key is present.** An unfiltered request pays exactly what it
paid before — which is every crawler hit and every one of the entity URLs in `sitemap.xml`. A
filtered request pays one extra resolve (3.6 ms carrier, 4.6 ms aircraft, the figures § What the
proxy's query actually costs already records). The alternative — a structural bound only — makes an
unresolvable filter a **cacheable 200**: `/carrier/DL?type=NOPE-1` would render DL's ordinary
unfiltered page under `HTML_CACHE`, a distinct CDN entry per spelling, for a filter naming nothing.
That is the failure this branch exists to refuse, and the dataset is rebuilt monthly, so a refusal
pinned for an hour outlives its cause by less than the condition that caused it.

**The value bound runs on the RAW BYTES, and mirroring `y` here would reproduce a live hole at a
bigger radius.** `proxy.ts` reads `y` with `new URLSearchParams(rawQuery).get("y")`, which
percent-decodes, and `canonicalQuery.ts` never inspects a value — so `y=%3201%39` arrives as
`"2019"`, `parseYear` passes, and `/airport/SEA?y=%32019` is a distinct CDN cache key for a
byte-identical page under a one-hour shared cache. That family is bounded for a four-digit year and
is **left open deliberately** (§ What this does not close). These two keys carry *textual* values,
whose percent-spelling family is far larger, so `lib/map/mapFilter.ts` takes `bounds.ts`'s shape
instead: checked on the raw bytes before any decode, through the codec's own `splitPairs`, per that
module's rule — once the bytes carry no `%`, `pyUnquote` is the identity, so the raw bytes *are* the
decoded value.

Both patterns are measured against the real catalog rather than guessed, and both are
**upper-case only**, so one value has exactly one spelling:

| key | pattern | measured against |
|---|---|---|
| `carrier` | `[A-Z0-9]{2,3}` | every one of `dim_carrier`'s distinct codes, all 114 fact-present ones included — zero lower-case, none longer than 3 |
| `type` | `[A-Z0-9-]{1,12}` | every `slugFor(short_name)` over `dim_aircraft_type`, all 112 fact-present slugs included — none longer than 8 |

`mapFilter.test.ts` sweeps both against the live catalog *through the resolver*, so a BTS refresh
shipping a four-character carrier code fails a test rather than silently refusing a real entity on
a served page — the `MAX_SLUG_SEPARATORS` discipline applied to a bound whose job is to be narrower
than the data it admits. The length ceilings are a cost bound, not a cache bound: the cache-key
family is closed by resolution, since an unresolvable value is `no-store` however it is spelled.

Refusing a non-canonical spelling rather than redirecting to the canonical one is forced, not
preferred: a path segment 308s on case, but a query **value** has no redirect mechanism available
to it, because `canonicalQuery.ts` decides the key set and inspects no value. Refusing is the
honest remaining answer, and it is what makes each resolver's `redirect` outcome structurally
unreachable from the filter path — both are still handled, in the fail-safe direction.

**`/carrier/PA` is `notFound`, not `ambiguous`, so the resolver MAPS rather than inventing an
outcome.** `CarrierResult` is a three-way union with no `ambiguous` kind. `lookupCarriersByCode`
filters to fact-present airlines, so `PA` returns nothing and `resolveCarrier` takes its `notFound`
branch — and the collision surfaces only in the *second* query it makes to word that 404,
`carrierHoldersByCode`: airline_id 20384 and 20386 (both "Pan American World Airways") plus 20389
"Florida Coastal Airlines", an unrelated carrier sharing the code. So more than one holder is
`ambiguous`; **zero or one is `unknown`** — one holder is not a refusal to choose, it is a single
airline that has never filed a T-100 Segment row, which is the common carrier 404. Aircraft is the
opposite shape: ambiguity arrives as a thrown `AmbiguousCodeError`, so the resolver calls
`resolveAircraftSlug` and never `lookupAircraftByName`, which would inherit the throw onto a path
with no `try`/`catch` around it.

**Both branches sit below the `OG_ROUTES` loop**, where `/airport`'s does, and as with `/airport`
the order alone keeps no card out: `carrierSlugFromPath("/carrier/DL/opengraph-image")` is null,
because every entity slug reader takes one segment. Were a reader to accept a `/`, these branches
`return`, so from above the loop every carrier and aircraft card would be answered by resolving
`"DL/opengraph-image"` as a slug.

**The 308 had to learn to carry the query.** Both pages built their redirect target from the slug
alone, so `/carrier/dl?type=B737-8` would have 308ed to `/carrier/DL` with the filter gone and the
destination rendering the unfiltered view with no error anywhere — the identical measured bug
`/airport` fixed with `airportRedirectTarget`. Both now read the raw query off `RAW_QUERY_HEADER`,
never off `searchParams`, and append it verbatim.

**The keys are admitted before any page consumes them, and that window closes in the same PR.**
#106 ships the admission layer only: the proxy resolves `type`/`carrier` and answers for them, but
the map surfaces that *read* them are #107 and #108. So on a #106-only tree
`/carrier/DL?type=NOPE-1` and `/carrier/DL` return HTML that is byte-identical apart from the RSC
payload echoing the query — a 200 rendering the unfiltered page for a URL that names a filter,
which is the "silently renders a different query than the URL encodes" failure the 308 fix one
paragraph up exists to prevent. It is tolerable only because **epic #5 ships as ONE pull request
containing #106, #107 and #108 together**, so the state never exists on `main`, only between
commits on the branch.

That "only between commits" is load-bearing rather than reassuring, because **nothing purges the
CDN on deploy** — there is no purge step in `deploy/` or `.github/`. Had #106 deployed alone, a
filtered URL cached during that window would have gone on serving the unfiltered body for up to
`HTML_CACHE`'s hour plus its `stale-while-revalidate` day — ~25 hours *after* #107 made the filter
real, with nothing to invalidate it.

**So this is a REQUIREMENT ON THE MERGE, not an observation about one.** Nothing in the repo
enforces it — no test, no gate, and no CI job can see which commits share a PR. State it as the
precondition it is: *`#106` must not land on `main` without a page that consumes `type`/`carrier`.*
A cherry-pick of the admission layer alone, a revert of #107 that leaves #106 standing, or a
partial backport all re-open the window, and each of those is a plausible future action taken by
someone who never read this paragraph.

**If you are that person, the one-line fix is:** narrow `isFilterCacheable` (`proxy.ts`) to admit
`kind === "none"` only, which makes every *filtered* URL `no-store` and cacheable again the moment
the consuming page lands. It was deliberately not done that way here, because it inverts a
property the test suite currently pins — wave 2 would have to remember to flip it back, trading
one procedural dependency for another. The failure directions are what settle it: forgetting the
flip costs caching on a working page, while forgetting to ship together costs correctness. The
cheaper mistake belongs on the side that is recoverable, which is why the epic ships as one PR and
this paragraph exists to say so out loud.

**Filtered views stay out of `sitemap.xml` by construction, and no exclusion rule was added.** No
URL constructor in `lib/sitemap.ts` appends a query string and `app/sitemap.ts` only prefixes
`BASE_URL`, so there is nothing to exclude. Adding a filtered URL would also move
`sitemap_urls_total` and fail `test_stated_counts.py`, which registers both files.

Mutant table (`mapFilter.ts`, `proxy.ts`, `canonicalQuery.ts`, `carrier.ts` — each run and then
reverted; 1–5 against a **served** build, 6 against both, 7 against the unit suite):

| # | Mutation | What went red |
|---|---|---|
| 1 | `entityOk && filterOk` → `entityOk` in the `/carrier` branch | every `no-store` / `s-maxage` pair in § 11b except the resolvable one |
| 2 | `ambiguous` mapped to `ok` on the first holder | the `CE-180` and `PA` pairs only — the `unknown` cases stayed green |
| 3 | the value read with `new URLSearchParams(rawQuery).get(…)` | the `%42737-8` and `%44L` pairs only |
| 4 | `canonicalize()`'s throw on a leading `?` restored | **16** checks — the status and Location rows of all **seven** section-15 doubled-`?` entries (a leading `?` 500s every gated path, not only the two added here), plus the follow-the-redirect pair. The `no-store` halves stay GREEN on a 500, since Next's error response carries `no-store` of its own |
| 5 | `isFilterCacheable` → `kind !== "unknown"` | the `CE-180` and `PA` pairs only, everything else green |
| 6 | `CarrierResult.notFound.holders` returned empty | **nothing in `app/smoke.sh` — 544/544 still green** — and three `mapFilter.test.ts` cases red |
| 7 | the ambiguity threshold `holders.length > 1` → `> 2` | the `2T` case ALONE. `PA` has three holders and stays ambiguous under it, so `PA` cannot pin this edge; `02Q` pins the other one (a single holder must not be ambiguous) |

Mutant 6 is the one worth reading twice. Both `unknown` and `ambiguous` are `no-store`, so a served
build cannot tell them apart: every smoke check stays green while the resolver silently stops
distinguishing "nothing holds this code" from "three airlines do". **The ambiguous/unknown
distinction is guarded by the unit tests alone**, which is the inverse of this file's usual warning
and worth stating in the same breath — `app/smoke.sh` sees the cache header, not the reasoning
behind it.

**That is acceptable only while nothing renders the difference, and #107/#108 end that.** The
moment a page words the refusal — "no aircraft type named X" versus "X names two airframes, pick
one" — the two outcomes produce different BYTES, and a served-build needle on each becomes the
discriminator this gate is currently missing. Treat it as an obligation on the page tasks, not an
optional extra: the mutant above is exactly the regression it would catch, and today nothing would.

Mutants 2 and 5 redden the same two checks by different mechanisms — one corrupts the resolver, the
other the predicate — which is why both are run rather than either standing in for the other.

### `/explore`'s query VALUES — bounded at the origin, because a pure function can decide them

The key gate above closes which query KEYS a path reads. It closes nothing about their VALUES, and
the value axis was the larger of the two (#52). `decode()` validates *identifiers* against the
catalog through `renderPivot`, and — since #87 — the TYPE of each filter value; it validates
nothing else about a value. Measured against the real codec before
the fix, every one of these decoded cleanly and rendered a distinct 200 under `HTML_CACHE`:

| key | what constrained it | family |
|---|---|---|
| `t` | `MONTH_RE` (`/^\d{4}-(0[1-9]\|1[0-2])$/`) only — 10,000 × 12 values per side, and nothing required `from ≤ to` | **1.44×10¹⁰** ordered pairs |
| `n` | `parsePyInt` — any integer at all | unbounded |
| `n`, `v` | nothing: `n=25`, `n=025`, `n=0025`, … `n=%32%35`, `n=%2B25`, `n=2_5` all decode to 25 | unbounded **again**, in spelling |
| `t`, `k`, `d`, `m`, `s`, `g` | nothing: `decode()` percent-decodes at `urlstate.ts:179` and checks the shape 35 lines later at `:214`, so every byte may be sent literally or as `%XX` in either hex case | **110,592** spellings of `t=2015-01:2015-12` alone (2¹² digits × 3² hyphens × 3 for the colon) — ~**1.1×10⁹** with the ordered pairs above, before `k`/`d`/`m`/`g`/`s` multiply it |
| `d`, `m` | nothing: split on `,`, and neither `normalizeQuery` nor `renderPivot` dedupes | unbounded in the NUMBER of repeats of one token |

**A shape regex downstream of `pyUnquote` is not a spelling bound.** `MONTH_RE` pins `t` to four
digits, a hyphen and a two-digit month — of the *decoded* value, which is the one thing it can
never constrain the bytes to. The same holds for `URL_TO_GRAIN` on `k`, `URL_TO_GROUPING` on `g`
and the catalog allowlist on `d`/`m`/`s`: each validates a token that `pyUnquote` has already
produced. Measured on a served build, all of these returned **200, `s-maxage=3600`, and a
byte-identical 36,632-byte page**: `t=2025-05:2026-04`, `t=%32025-05:2026-04`,
`t=2025-05%3A2026-04`, `t=2025-05%3a2026-04` and
`t=%32%30%32%35%2D%30%35%3A%32%30%32%36%2D%30%34`. `m=seats,seats,seats` returned 42,420 bytes and
`m=seats`×200 returned 661,824 — distinct pages, all cached, all unbounded.

Bounding a value's *range* therefore reduces the family by nothing on its own, on any key. That is
true of `n` (`n=25`, `n=025`, `n=0025`, …), of `v` (`v=1`, `v=01`, `v=+1`, `v=%31`), and equally of
every textual key.

**The bound is a SERVER ADMISSION policy, not a codec check, and that placement is load-bearing.**
`docs/product/features.md` states the codec's contract as *"Reference implementation:
`pipeline/urlstate.py`; the TypeScript port must match it exactly"*, and `pipeline/urlstate.py`
records the reversed range as a **"Known accepted gap … Not guarded here on purpose"** — a
judgement about *meaning* (a backwards range is a plausible reading that returns zero rows) made by
a module that runs in CI and never faces a CDN. Putting the bound inside `decode()` would silently
make the port stricter than the spec it is pinned to and falsify a shipped product doc, and would
make a frozen public codec depend on `new Date()`. So `app/src/lib/pivot/bounds.ts` owns the rule
and `decodeRequest` composes it with the codec — exactly the relationship `lib/year.ts` already has
with `/airport`'s `y`, where no codec owns `parseYear` either. `bounds.test.ts` pins the boundary
from the other side: bare `decode()` must still accept every value above.

**One wiring point, three entry points.** `proxy.ts`'s `isExploreCacheable`, `/api/pivot`'s handler
and `ExploreView` all call `decodeRequest` instead of `decode`, and every downstream behaviour then
already existed: the proxy's `catch` answers `no-store`, the handler's `instanceof UrlStateError`
answers **400** + `no-store` (never a 307 — a JSON endpoint must not redirect an XHR), and the page
renders its named "This permalink can't be read" error with the message wired through. A fourth
entry point copying three lines out of four is the failure `ENTITY_ROUTES` and `QUERY_ROWS` are both
tables to prevent; this is the same defence.

**`/api/pivot` is in scope deliberately.** Its `QUERY_ROWS` row already declares `keys:
ALLOWED_KEYS` — "the SAME keys as /explore, and for the same reason" — and its *successes* carry
`PROJECT_CACHE`, thirty days, ten times any HTML page here. Excluding it would have left the
**longer-lived** unbounded family outside the fix, which is the `exempt`-means-the-rules-are-off
misreading that already left this exact path's `&&` axis a 30-day-cached 200.

The rules, and why each bound is the one it is:

- **`t`'s months must fall in a year `parseYear` already accepts**, i.e. `2015-01` through the
  current wall-clock year's December. Not a second constant: `monthInWindow` calls `parseYear`, so
  `y` on `/airport/:code` and `t` on `/explore` cannot disagree about which months this dataset
  covers. Wall-clock, never a literal year, for the reason the `y` section above already gives.
- **The upper bound is YEAR-END, not the current month.** `/airport/ORD?y=2026` maps through
  `yearWindow(2026)` to `2026-01 → 2026-12`, months past `asOf`; a month-tight bound would refuse on
  `/explore` the very window `/airport` hands the user, to save four months out of 144. Months past
  `asOf` simply return no rows.
- **`from ≤ to`, with `from == to` allowed** — a single-month query is legitimate and `encode()`
  emits it.
- **`n ≤ 1000`.** An order of magnitude above the largest `n` this product ever puts in a permalink
  (100). Measured on a served build, one query at three limits: n=25 → 73,300 bytes; n=100 →
  240,014; n=1000 → **2,225,172** (~2,225 bytes per row, since the Explorer has no pagination and
  every row ships twice, body plus RSC payload). The ceiling costs 2.2 MB, comparable to
  `/sitemap.xml`; what it refuses is `n=100000`, a ~220 MB response this box would have built and
  let a CDN store once per spelling.
- **`n`'s lower bound is NOT restated here.** `render.ts` already rejects `limit <= 0` by name and
  `decode()` runs `renderPivot` first, so `n=0` keeps the accurate "limit must be a positive
  integer" message. A second validator for one boundary is how two rules drift into disagreeing;
  `bounds.test.ts` pins that `checkBounds` stays silent about it.
- **`n` and `v` must be spelled as a plain decimal**, checked on the RAW bytes before `pyUnquote` —
  `%32%35` unquotes to `25`, so a check that runs after decoding cannot see the difference.
- **`t`, `k`, `d`, `m`, `s` and `g` must carry no `%` at all**, on the same raw bytes and for the
  same reason. The rule is deliberately *not* a second shape regex per key: `pyUnquote` returns its
  input unchanged when it contains no `%` (`urlstate.ts:62`), so once these bytes carry none, the
  raw bytes **are** the decoded value and every validator that already exists — `MONTH_RE`,
  `URL_TO_GRAIN`, `URL_TO_GROUPING`, the catalog allowlist — pins them directly. One value, one
  spelling, without `bounds.ts` restating a single one of those shapes. That is the same
  drifting-duplicate-validator rule that keeps `n`'s lower bound in `render.ts`.
- **`f` is exempt from that rule, and the exemption is load-bearing.** `encode()` builds it as
  `f=${quote(key)}:${values.map(quote).join(",")}`, so a filter value legitimately carries `,`,
  `:`, `&`, `=` and spaces — `filter_value_encodeuricomponent_divergence` is
  `f=origin_state:2T%20%281%29,O%27Hare,…`. Banning `%` there would break permalinks this product
  has already shipped. Both `bounds.test.ts` and `app/smoke.sh` assert the exemption, so a blanket
  "no `%` anywhere" reddens rather than ships. The exemption is from *this module's* spelling rule
  only — a filter value on an integer-typed dimension is bounded by `render.ts` instead (§ What
  this does not close). That is why the two reserved-character goldens carry their values on
  `origin_state`: a VARCHAR dimension is the only kind that can hold them.
- **No token may repeat in `d` or `m`.** This one is invisible to a spelling rule (every repeat is
  spelled the one legal way) and to a range rule, and it is not a codec question either: `encode()`
  cannot emit one, since a repeated dimension is a duplicate `GROUP BY` key that changes no row and
  a repeated measure is a duplicate `SELECT` alias. Order is left alone — `d=a,b` and `d=b,a` are
  genuinely different pivots.

Result: every remaining family is **one cache key per distinct query**, rather than unboundedly
many per query — which is the claim this fix can actually make, and the one worth making. `t`'s
value axis is 10,440 ordered pairs today (the count is wall-clock-dependent: 144 months now, 156
from 2028, because `parseYear`'s upper bound advances every January) and `n`'s is 1,000. What is
*not* bounded to a small number is the count of distinct queries the catalog can express —
ordered subsets of the dimension and measure allowlists — and that is a property of the product
being expressive, not of the URL grammar being loose. Every rule above is decided by a pure,
synchronous, database-free function on the request hot path, the same shape as `parseYear`.

Mutant table (run and reverted; each edit was read back off disk before its result was believed,
and every touched file checksummed identical afterwards):

| # | Mutation | Test(s) reddened |
|---|---|---|
| 1 | `parseYear` drops its LOWER bound | `bounds.test.ts` "rejects a month before the data window" only — the upper-bound test stayed green |
| 2 | `parseYear` drops its UPPER bound | "rejects a month past the current calendar year" only |
| 3 | `checkBounds` rejects everything | **16**: all seven `checkBounds` positives (four "accepts …" boundary tests, both message tests, and "does NOT restate the positive-integer rule that renderPivot already owns"), all seven `decodeRequest` wiring tests, and both shipped-permalink corpora — the anti-vacuity control for 1–2. It does **not** redden "keeps renderPivot's own message for a non-positive limit": `decode()` runs first and throws there before `checkBounds` is consulted |
| 4 | `from ≤ to` deleted | "rejects a reversed range whose two months are BOTH inside the window" only |
| 5 | ordering written strict (`>=`) | "accepts a single-month range, where from equals to" only |
| 6 | `n` ceiling deleted / off-by-one (`>=`) | "rejects a limit above MAX_LIMIT" / "accepts MAX_LIMIT itself" respectively |
| 7 | `checkBounds` restates the positive-integer rule | "does NOT restate the positive-integer rule that renderPivot already owns" |
| 8 | `decodeRequest` never calls `checkBounds` | **only** the `decodeRequest` wiring tests — all eleven `checkBounds` unit tests stayed green, which is what makes them a separate claim from the wiring |
| 9 | spelling regex loosened to `PY_INT_RE`'s own set | all five spelling tests |
| 10 | `v` dropped from the numeral keys | the two `v` tests only |
| 11 | the bound moved INTO `decode()` | "bare decode() is untouched" — the port-parity boundary |
| 12 | ceiling lowered to 24 | both shipped-permalink corpora (9 goldens, 8 hardcoded hrefs) |
| 13–15 | each entry point reverted to bare `decode()` | that entry point's four/five negatives, with its control green in every case |
| 16 | `/explore` branch forced to unconditional `no-store` | "still long-caches the SAME query with every value in bounds" — the control's own control |
| 17 | `decodeRequest` made a pass-through, **on a served build** | 16 of the then-26 new `app/smoke.sh` checks; all four served controls stayed green |
| 18 | `t` dropped from `LITERAL_KEYS` | its three `checkSpelling` tests (encoded digit, encoded structural colon, lowercase hex) and `decodeRequest`'s "rejects a percent-encoded t" — **4**, and nothing else |
| 19, 28–30 | `d`, `k`, `m`, `s` dropped from `LITERAL_KEYS`, one at a time | that key's own named test only — 2 for `d` (it also owns the encoded-comma test), 1 each for `k`, `m`, `s`. One test per key exists so a single-key regression names itself |
| 20 | `g` dropped from `LITERAL_KEYS` | "rejects a percent-encoded g" only |
| 21 | `f` **added** to `LITERAL_KEYS` (a blanket "no `%`" rule) | "leaves f alone, because percent-encoding is that key's own escape mechanism" **and** "accepts every one of the 9 golden URLs" — the exemption is pinned from both sides |
| 22 | the `%` scan narrowed to well-formed uppercase escapes (`/%[0-9A-F]{2}/`) | "rejects LOWERCASE hex, which doubles the family again per encoded byte" only |
| 23 | `checkSpelling` rejects everything | **11**: every `checkSpelling` positive, four `decodeRequest` wiring tests, and both shipped-permalink corpora — the anti-vacuity control for 18–22 |
| 24 | the repetition rule deleted | its three `checkBounds` tests, its message test, and `decodeRequest`'s "rejects a repeated measure" — **5** |
| 25 | the repetition rule applied to `m` only | "rejects a repeated dimension" only |
| 26 | repetition compared as ADJACENT neighbours (`tokens[i] === tokens[i-1]`) | "rejects a repeat that is not adjacent" and the message test — `a,b,a` walks straight past a neighbour compare |
| 27 | `decodeRequest` composes `checkBounds` only | the three spelling wiring tests only; the repetition wiring test stays green, because that rule lives in `checkBounds` — which is what makes the two separate claims |


### What the proxy's query actually costs

Calling this *"one extra read of dimension-sized tables … on a request that is about to run a
much larger pivot"* would be **wrong by roughly an order of magnitude, and in the direction
that matters** — the pattern is repeated on four pages. The numbers, read-only against the built database,
`memory_limit=1GB`, five warm runs, at DuckDB's default thread count (which is what the
server runs with — `db.ts` never sets `threads`) and, in brackets, capped to `threads=2`:

| Query | At `6a6b11c` | Now | Note |
|---|---|---|---|
| `lookup_airport_by_code.sql` (the proxy's, and the page's) | 43–51 ms [same] | **8 ms** [17 ms] | filters `dim_airport` by presence in `fct_segment_month` — 3.36 M rows, not a dimension read |
| `lookup_airport_code_exists.sql` (404 reason only) | 1.8–2.4 ms | unchanged | genuinely dimension-only |
| A `/route/JFK-LAX` carriers pivot | ~7–9 ms | unchanged | the query the lookup precedes |
| `lookup_carrier_by_code.sql` (`/carrier/*`) | — | **3.6–3.7 ms** | same method; correlated `EXISTS` was 15.1–15.8 ms |
| `lookup_aircraft_by_name.sql` (`/aircraft/*`) | — | **4.6–4.8 ms** | same method; correlated `EXISTS` was 23.2–24.5 ms |

The carrier and aircraft rows were measured in the same run as the `lookup_airport_by_code.sql`
row above, which reproduced at 8.5–9.1 ms — so they are comparable rather than merely adjacent. Both are
cheaper than the airport lookup because they probe a single fact column instead of a union of
two; both use `IN (SELECT DISTINCT col …)` rather than the plain `IN (SELECT col …)` for the
same reason `UNION` beat `UNION ALL` there — 114 and 113 distinct probe values against one per fact row.

**`/route` runs TWO pivots, and the second one is the larger.** Measured **in-process**, through
`runPivot`/`fetchAircraftMix` against the built database on `/route/JFK-LAX`, warm, median of
8 runs at DuckDB's default thread count — so each figure includes that call's own
`loadAllowlist()` (two catalog reads) and `resolveRows()`, i.e. what the page actually pays,
not the bare SQL:

| Work | Rows | Warm median |
|---|---|---|
| carriers pivot, trailing 12 | 5 | **10.9 ms** |
| aircraft-mix pivot, full window | 996 | **20.0 ms** |
| the two **serially awaited** | | **30.1 ms** |
| the two under `Promise.all` | | **20.2 ms** |

They share nothing — different windows, different dimensions, and `connect()` hands each its
own `DuckDBConnection` off the single memoized instance — so the serial form pays for
both in turn for no reason. Concurrent, the pair costs what its slower half costs: **a 33%
saving on the page's DB work, for free.** Every multi-pivot page uses `Promise.all` for that
reason.

**`/airport/<code>` runs THREE pivots per request**: the carriers table/stat-strip pivot
(`fetchAirportTraffic`), the fleet-mix chart pivot (`fetchAirportMix`), and the network-map
pivot (`fetchAirportNetwork`) — `page.tsx:269-273`.

**That count is what `endpoint_airport_id` buys.** An airport is both endpoints, and without a
first-class either-endpoint filter each of the page's two grains has to be assembled as
`origin + dest − (origin ∧ dest)` — three pivots each, six for the page.
`endpoint_airport_id` (`filter_only`, `filter_mode='either'`, compiling to
`(origin_airport_id IN (...) OR dest_airport_id IN (...))`) collapses both unions to one pivot
apiece. The six-pivot form measured **54.2 ms** under `Promise.all` and saved only 16% over
serial, against this page's 41% — six full scans of `fct_segment_month` contend for the same
buffer pool, so the wave costs more than its slowest member. It was 2.7× `/route`'s DB work per
page, on the pages most likely to be linked, and it did not yet include the network map.

In-process, warm, median of 8 (first two discarded as JIT/cache warm-up), through the real
exported functions (`fetchAirportTraffic`, `fetchAirportMix`, `fetchAirportNetwork`) against
the built database, on `/airport/SEA`, trailing-12 window for the traffic and network pivots,
full window for the mix pivot:

| Work | Warm median |
|---|---|
| traffic pivot (carriers table + stat strip) | 21.6 ms |
| mix pivot (fleet chart, full window) | 26.9 ms |
| network pivot (map) | 22.4 ms |
| all three under `Promise.all` | **40.0 ms** |
| all three serially | 68.1 ms |

Concurrency saves **41%** (68.1 ms → 40.0 ms), because three concurrent scans contend for the
buffer pool less than six do. Three pivots at ~22-27 ms apiece, concurrent, costs about what
`/route`'s two-pivot page costs (20.2 ms, above) plus roughly one more query's worth of
contention.

A direct read-only measurement of the mix query alone, at `threads=2` rather than the default,
puts it at 30–34 ms; a measurement of this query that omits its thread count and whether the
allowlist read is inside it is not comparable to another one.

The old form is **identical at 2 threads and at 12** — it does not parallelise, which is
itself the tell that it was re-scanning rather than probing. Both figures reproduce; a
measurement of this query that omits its thread count is not comparable to another one.

The lookup ran a correlated `EXISTS (… WHERE f.origin_airport_id = id OR f.dest_airport_id
= id)`. The `OR` across two columns defeats a hash semi-join, so DuckDB re-scanned the fact
table per candidate row. Rewriting it as a semi-join against `origin ∪ dest` is 5.5× faster
(2.7× at two threads) and selects exactly the same airports — proven exhaustively over every `is_latest` code
against the real database, not sampled: `pipeline/tests/test_resolution_invariants.py`'s
`test_reverse_lookup_selects_exactly_the_fact_present_current_airports` diffs the shipped
file's result set against the `EXISTS` form's, both directions, and a mutation that drops
only destination-only airports fails it by 50 rows.

**It is still the largest single query on the route path**, and a 404 runs it **three times** —
proxy, page, then `not-found.tsx`'s reason (`proxy.ts:750`) — with no CDN absorption, over an
unbounded URL space. Each of the three also runs `airportCodesExist` on the unknown-code branch
(`routePair.ts:48`), so a 404 costs **three runs of the 8 ms lookup plus three dimension-only
probes**. The probe has not been timed under this file's own conditions — warm, read-only, five
runs, DuckDB's default thread count — so it is stated as a shape and not added into a total; a
figure carrying fewer conditions than its neighbours is how the numbers in this repo rot. **The
edge bounds the RATE of that walk, never what any single miss costs**: `/route/` is inside the
rate limit's expression since #117 (§ What this does not close), which holds the walk to
1 req/s per IP per colo and does nothing about the size of the space. The per-request cost is
still the query's own, which is why the rewrite above matters. Do not
"optimise" it by dropping the fact-presence filter: that filter is what takes colliding
airport codes from 36 to 0, and `AUS` resolves to an airport closed since 1999 without it
([invariants.md § Entity resolution](../data/invariants.md)).

### One `DuckDBInstance` per process — and it takes `globalThis` to get there

**A module-level memo in `lib/db.ts` is three memos, not one** — so the proxy's query does not
run against an already-memoized `DuckDBInstance` unless the memo is on `globalThis`. Turbopack
emits the module into a separate server chunk per entry graph, and each chunk carries its own
copy of the module's state, so a module-level `let instance` was **three** memos. Measured
against `next build` output:
`access_mode` — a string that occurs only in `getInstance()` — appears in three emitted
chunks (proxy, page SSR, route handler), and open fds on `upgauge.duckdb` in the single
`next-server` process climbed **1 → 2 → 3** as `/`, `/route/JFK-LAX` and `/api/pivot` were
each hit for the first time.

Two consequences, one of them a live route back to the bug above:

1. **Three snapshots.** The three instances open at three different moments and each pins
   an inode for the process's life. If the database file were replaced between the proxy's
   open and the page's, a pair present in the proxy's snapshot and absent from the page's
   would get a long-cached header (`HTML_CACHE` today, `s-maxage=2592000` when this was
   the value before the `HTML_CACHE` split — the RISK described here is unchanged by
   which constant HTML pages carry) on a 404.
2. **Three buffer pools**, each defaulting to ~80% of system RAM, with no coordination
   between them, on an 8 GB box.

`db.ts` now memoizes on `globalThis` instead. The three chunks are plain `require`s in one
Node process, not vm contexts, so they share it: the same fd count stays at **1** after all
three entry points are hit. `app/smoke.sh` asserts that against a served build — no unit
test can, because a test has one module graph by construction. If a future Next isolates the
proxy into its own realm, this degrades to exactly the old behaviour (one memo per realm)
rather than breaking, and that smoke check is what would say so.

### `app/smoke.sh` served its checks through npx's cache, not the pinned `next`

**The gate that exists to catch production-only bugs was serving its checks under a Next this
repo does not pin.** `app/smoke.sh` started every server with `next start app -p "$PORT"` via
`npx`, run from `$ROOT` — but there is no root `node_modules` and no root `package.json`, so npx
cannot resolve `app/node_modules` and falls back to its own cache instead. Traced 2026-08-09: it
resolved `~/.npm/_npx/8b377f6eec906bc4/node_modules/next`, a cached download that happened to be
`16.3.0`, the exact version `app/package.json` pins (`"next": "16.3.0"`, not a range). On a cold
npx cache — a fresh clone, a fresh CI runner, a cleared `~/.npm` — npx fetches `next@latest`
instead, serving the gate's checks under a Next this repo never pinned, tested, or shipped. CI
runs `make app-smoke` through this same code path, so the exposure was not local-only.

**Fix:** `app/smoke.sh` resolves `NEXT_BIN="${ROOT}/app/node_modules/.bin/next"` directly, fails
loudly if it is missing (`make install` not run), and asserts the installed
`next/package.json` version equals `app/package.json`'s declared `"next"` pin — a plain string
equality, since the pin is exact — before starting anything. One `serve_next <port> <logfile>
[VAR=value...]` function wraps all four servers this script starts (the primary server and the
three gap-check servers), so the pinned binary cannot be reintroduced as `npx` at one call site
and missed at the others.

### One canonical key set per cacheable URL

**Key set, not spelling.** The gate decides by byte-equality over the query *keys* a path reads.
Key *order* survives and *values* are never inspected, so a cacheable URL still has many spellings
— see § What this does not close, below. The wider claim ("exactly one cacheable spelling") is what
this section, `CLAUDE.md` and `canonicalQuery.ts`'s own header all said first, and it was never
true of anything that shipped.

Cloudflare's default cache key includes the full query string, so an unknown query key is not
cosmetic: it is a distinct cache entry, and `?x=1…N` is an unbounded family of them, each a
guaranteed origin miss. Measured on a served build at `4aa8087`, before the gate:

| request | status | `Cache-Control` |
|---|---|---|
| `/watch?x=1` | 200 | `s-maxage=3600` |
| `/airport/ORD?y=2019&junk=1` | 200 | `s-maxage=3600` |
| `/carrier/DL?utm_source=x` | 200 | `s-maxage=3600` |
| `/route/JFK-LAX?cachebust=99` | 200 | `s-maxage=3600` |
| `/explore?…&bogus=1` | 200 | `s-maxage=3600` |
| `/sitemap.xml?x=1` | 200 | `s-maxage=2592000` — 2.4 MB, ~45 ms of DuckDB, 30 days |
| `/robots.txt?x=1` | 200 | `s-maxage=2592000` |
| `/api/pivot?…&bogus=1` | 400 | `no-store` — already closed, in the handler |
| `/search?q=DL&x=1` | 307 | `no-store` — never cacheable |

`/` is missing from the rows above for a different reason, not a survivor of this bug: at
`4aa8087` the proxy did not yet decide its header, and it returned Next's own
`private, no-cache, no-store, max-age=0, must-revalidate` unconditionally, so a junk query on it
changed nothing — there was no long-cached response yet for one to corrupt. Once Task 1 landed,
`/` joined the same exposure the seven rows above demonstrate, for **fifteen** paths the proxy
gates (the seven shown, plus `/aircraft/:name`, `/watch/:preset`, `/explore/filter/:dim` and the
four `opengraph-image`
routes, all the identical mechanism as a row already shown). `/api/pivot` is a **sixteenth**
cacheable path — its own successful responses
take the identical `PROJECT_CACHE` value `/sitemap.xml` and `/robots.txt` do — and it is closed by
its own handler rather than by the proxy (§ `/api/pivot` closes its own, below). `/search` alone is
never cacheable, gated or not.

`app/src/lib/canonicalQuery.ts`'s `QUERY_ROWS` declares every route the proxy answers for, one row
per route, and the legitimate query keys of each: it is both the proxy's whole notion of "ours"
(`isOurs()`) and its key table. `canonicalQuery.test.ts` asserts its agreement with the
`app/src/app` file tree, less the pinned `NOT_OURS` set. It is a strict superset of `ENTITY_ROUTES`
(**1 row** — `/route/:pair`,
the only entity page whose cacheability is still answered by its slug alone; `/airport` left in
M7 Task 9 and `/carrier`/`/aircraft` in #106, each for a second cacheability input the table's
one-resolver shape has no slot for), so row-for-row agreement with the latter isn't a property
that test could assert. The four card rows carry
`NO_KEYS` plus the framework's own cache-buster shape (§ The OG cards). An unknown key gets a **307 to
the canonical URL under `no-store`**, answered before any database probe: origin cost is ~0 instead
of a full render, the CDN stores nothing, and a visitor arriving with a tracking param still lands
on the page. A duplicated key gets `no-store` with **no**
redirect — there is no canonical form, because choosing one occurrence renders a different query
than the URL encodes, which is `decode()`'s own reason for erroring on duplicates.

**The predicate is byte-equality against the canonical string, not "were any unknown keys
present".** `?&`, `?&&`, `?&&&…` carry no key to reject and were each a distinct cacheable entry;
byte-equality closes that axis, and a trailing `&` and a leading `?` with it.

**Key *order* survives, and the reason this document gave for that was false.** It read "a bounded
family the app emits itself, not an attacker-chosen one". `encode()` emits exactly one order
(`urlstate.ts`), so every *other* permutation of `/explore`'s nine keys is chosen by whoever typed
the URL — up to 9! = 362,880 of them, more once repeated `f` interleavings are counted, each a
distinct one-hour entry backed by a full DuckDB render. The decision to preserve order stands on a
different ground: that family is **finite and bounded**, where `?x=1…N` is not bounded at all, and
the two cures are both worse than the disease. Redirecting to a fixed order rewrites permalinks
people already hold and made their screenshots from; and the byte-for-byte rejoin that preserves
order is the same mechanism that keeps a percent-encoded `,` inside a filter value intact
(`skipProxyUrlNormalize`'s whole reason for existing). Accepted, not closed.

**A leading `?` is a spelling, not a wiring bug — and calling it one 500ed the entire site.** An
earlier revision of `canonicalize()` threw on a `rawQuery` starting with `?`, documented as
something "a real request can [not] trigger through correct wiring". `proxy.ts` derives that value
with `new URL(request.url).search.replace(/^\?/, "")` — **non-global**, so it strips one `?` of
two — and `proxy()` has no `try`/`catch` around the call. Measured end to end against a served
build, first at `d109845` and again in the fix wave by restoring the throw on top of the fix
(mutant 8, below):

| request | with the throw | now |
|---|---|---|
| `/watch?x=1` | 307 `no-store` → `/watch` | 307 `no-store` → `/watch` |
| `/watch??x=1` | **500** | 307 `no-store` → `/watch` |
| `/watch???` | **500** | 307 `no-store` → `/watch` |
| `/route/JFK-LAX??cachebust=99` | **500** | 307 `no-store` → `/route/JFK-LAX` |
| `/airport/ORD??y=2019` | **500** | 307 `no-store` → `/airport/ORD?y=2019` |
| `/sitemap.xml??x=1` | **500** | 307 `no-store` → `/sitemap.xml` |

Reachable on every gated path — `/`, `/sitemap.xml` and every entity page included — by any
client, with no auth and no unusual encoding, and `?x=1…N` behind a doubled `?` is itself an
unbounded family of origin-hitting 500s: the exact cost shape this branch exists to close, minted
by the branch itself. At `4aa8087`, before the gate existed, the same URL was an ordinary
long-cached 200 — *derived, not re-measured*: no branch there read the query string at all, so
`/watch??x=1` took the identical path to `/watch`, which that commit's own row above records as
200 `s-maxage=3600`. The fix is that the module is **total**: rule 0 drops the whole leading run
of `?`s (the whole run, so `/watch??x=1` and `/watch???x=1` land on the same URL rather than
forming a chain) and byte-equality then produces the redirect. The same predicates run in `isOurs()`
on every request the app receives, `/_next/static` included, so a throwing one would 500 the whole
site rather than the gated paths. `canonicalQuery.test.ts` asserts
totality over a corpus of hostile inputs, for both, and asserts that every `strip` location is itself clean —
the proxy 307s to it, so a location that would strip again is a redirect loop. No check in
`app/smoke.sh` used a doubled `?`, which is why neither `make app-smoke` nor `make image-smoke`
saw a 500 on every gated path; the section-15 loop carries **seven** of them — `/watch??x=1`,
`/watch???`, `/route/JFK-LAX??cachebust=99`, `/airport/ORD??y=2019`, `/sitemap.xml??x=1`,
`/carrier/DL??type=x` and `/aircraft/B737-8??carrier=x`.

### `/api/pivot` closes its own — `exempt` means the proxy does not redirect, not that the rules are off

`canonicalQuery.ts` declared `/api/pivot` exempt, justified by "the handler owns its own Response:
400 + `no-store` on an unknown key". True, and irrelevant to the keyless axis. `urlstate.ts`'s
`splitPairs` does `if (!chunk) continue`, so `/api/pivot?<valid permalink>&`, `&&`, `&&&`… all
decode cleanly and the handler returned **200 under `public, s-maxage=2592000`** — 30 days, ten
times longer than any HTML page the proxy's gate protects, each entry a full pivot render, on the
one path this section had declared closed. Measured by disabling the gate on top of the fix: a
trailing `&`, `&&`, `&&&` and a *leading* `&` all returned 200 under
`public, s-maxage=2592000, stale-while-revalidate=86400`. Key *order* is a separate axis, open on
this path exactly as on `/explore` and not closed by any of this.

So `exempt` now means only **"the proxy does not redirect this path"**. The rules apply to every
row: `queryVerdict()` evaluates them for every row, and `canonicalize()` — the proxy's entry point
and only that — answers `clean` for an exempt row. `app/api/pivot/route.ts` calls `queryVerdict()`
itself and answers **400 + `no-store`**, the same as it already does for an unknown key. It does
not 307: a redirect is a worse answer to an XHR than a named error, and that ruling is unchanged.
Neither side restates a rule — a second copy of the key table is what the module exists to prevent.

Two consequences worth stating plainly:

- **A behaviour change on a public endpoint**: `/api/pivot?<valid>&&` went from 200 to 400.
  Deliberate. `/api/pivot`'s row also had to stop lying — it read `keys: NO_KEYS`, harmless only
  while nothing evaluated it, and would have 400ed every real API query the moment something did.
  It now carries `ALLOWED_KEYS` and repeatable `f`, the same as `/explore`, because both entry
  points hand the identical raw string to the same `decode()`.
- **`/search` is untouched.** It is `no-store` unconditionally and must never redirect, so nothing
  consumes its verdict. Its row states its real key (`q`) anyway, because a row that lies is one
  wiring change away from acting on the lie.

### What this does not close

Written in the same idiom as § The gap, and for the same reason: a permanent doc that reads as if
`/explore` were finished is worse than one that names what is left.

**Every key but `f` is closed; `f` is narrowed, not closed.** `t`'s months and their ordering,
`n`'s ceiling, one spelling per value on `v`, `n`, `t`, `k`, `d`, `m`, `s` and `g`, and no repeated
token in `d` or `m` are all bounded at the origin by `app/src/lib/pivot/bounds.ts` — see §
"`/explore`'s query VALUES" above for the rules, the measurements and the mutants.

**One of `f`'s three axes is bounded, by the render pair rather than by `bounds.ts`.** A filter
value on a dimension whose fact column is an integer type must be a canonical non-negative decimal
within that column's width (`app/src/lib/pivot/render.ts` and its mirror `pipeline/pivot.py`); a
value on a VARCHAR dimension is not checked at all. The type is introspected from
`duckdb_columns()` by `sql/03_queries/catalog_dimensions.sql` — by the QUERY, never stored on the
view, so it ships with the code rather than with the warehouse asset — and the bound moves with the
column instead of with anyone's memory of it. It costs no extra query: `loadAllowlist()` is the
probe this branch already makes.

**For the composite `route`, the rule applies to each RAW part — split on `-`, never stripped.**
The parts were stripped of ASCII whitespace before checking, which left the whole whitespace family
open on the one dimension every `/route/` page links through: measured on the real warehouse,
`route:'  12478-12892'`, `route:'12478-12892\t'`, `route:'\n\n 12478-12892 \t'`,
`route:'12478 - 12892'` and `route:' 12478  -  12892 '` all returned rows identical to
`route:12478-12892`, and the runs may be any length, so the family is unbounded. Splitting without
stripping closes it, and removes a latent cross-language divergence with it — JS's `trim()` strips
U+FEFF where Python's `.strip()` does not, and `.strip()` strips `\x1c`–`\x1f` where `trim()` does
not, so with no strip on either side there is no whitespace set for the two runtimes to disagree
about. No production caller is affected: all four build the value from database integers
(`carrier/[code]/page.tsx`, `airport/[code]/endpoints.ts`, `map/airportNetwork.ts`, `watch.ts`).

That check exists because on `f` the value axis was not merely a cache-key axis: it was a cached
**500**. A filter compiles to `col IN ($p)` with the value bound as a VARCHAR parameter, so an
integer column handed a value it cannot cast throws a DuckDB Conversion Error at EXECUTION — after
the proxy has already resolved cacheability and written `HTML_CACHE`. Measured against the real
warehouse: `op_airline_id='2T (1)'`, `distance_group='99999'`, `quarter='999'`,
`op_airline_id='99999999999'`, `year='9223372036854775808'` and `route:99999999999-99999999999`
every one threw. Note the middle four — **every character of them is a digit**, so a digits-only
rule (which is what the `route` branch carried) admits all four.

**The rule is permissive on RANGE and strict on SPELLING, and both directions are deliberate.** The
range bound tracks the column's TYPE, never its content: `year`'s ceiling is INT64's, even though
every value the column holds is SMALLINT-shaped. Tightening it to fit the data would reject values
DuckDB accepts and buy nothing, so permissive is correct there. The spelling rule runs the other
way — deliberately NARROWER than DuckDB's cast, rejecting `+19790`, `19790.0`, `' 19790 '`,
`1.979e4`, `19_790` and `0019790`, every one of which DuckDB accepts and answers identically (all
six return the same 328,368 fact rows on `op_airline_id`). The asymmetry is the design: a permissive
range costs nothing, while a permissive spelling is an unbounded family of cache keys. Do not
"simplify" either axis into the other, and do not relax the spelling rule to "whatever DuckDB
takes" — that reopens exactly the family it exists to close.

**On duplicating the engine's type system.** The standing rule here is not to re-implement what
DuckDB already does. This check does it anyway, for one reason: a cast failure lands at EXECUTION,
after the proxy has committed a `Cache-Control`, so the engine's own rejection arrives too late to
be useful. Where the engine can refuse a value before anything is committed, leave it to the
engine; where it cannot, refuse first. That is the line, and it is why this check is not a
precedent for validating anything the engine would have caught in time.

Requiring the CANONICAL spelling, not merely a castable one, is the same measurement from the other
side. DuckDB accepts a wide family of spellings for a single integer, and each is a distinct CDN
entry for a byte-identical page: `0019790`, `000000019790`, `+19790`, `' 19790 '`, `19790\n`,
`1.979e4`, `1.9790E4`, `19790.0`, `19790.`, `19_790` and `1_9_7_9_0` each select airline_id 19790
(DL, 328,368 fact rows) and render `/carrier/DL`'s row. The leading-zero and underscore families
are unbounded, capped only by URL length. Hex is castable but is **not** one of them — `0x4D5E`
casts to 19806 (WAQ, 0 fact rows), a different carrier answering an empty page; it widens what the
canonical rule must exclude rather than duplicating a result. `encode()` emits only canonical integers, and `aircraft_type`'s zero-padded `079` is
VARCHAR — which this rule never touches — so no permalink this product has shipped can be spelled
a way it rejects.

**Three axes stay open.** `f` is legitimately **repeatable**, so the NUMBER of `f` tokens is
unbounded independently of any one value. And a VARCHAR dimension's value is arbitrary warehouse
text: `f=origin_state:<arbitrary string>` still decodes and still renders a distinct cacheable 200.
`f` also stays **exempt from `bounds.ts`'s spelling rule**, because `quote()` must escape `,`, `:`,
`&`, `=` and spaces inside a filter value, so `%` is meaningful there rather than redundant — both
`bounds.test.ts` and `app/smoke.sh` assert that exemption, so a future "simplification" to a
blanket `%` ban reddens instead of shipping.

**A fourth axis, on the four card paths: the cache-buster's own value.** It is admitted by shape
(§ The OG cards), so `16^16` spellings of it are canonical per card path, each a distinct CDN key
on a cacheable URL. Nothing at the origin bounds it: the value is a content hash this repo cannot
pin, so there is no literal to compare against and no pure function that decides one. It is a
strict narrowing over the alternative — without a row at all, every card path admits every query
key there is — and the residual goes to the same place `f`'s does, below. Do not read the shape as
licence to widen this pattern to a row whose value set the app does not itself generate.

**`f` is left to the edge deliberately, and a key table could not have expressed it anyway.**
`QUERY_ROWS` maps a path to the *names* it reads. Deciding whether `f=origin_state:XX` names a real
state is a property of the WAREHOUSE — a DATA read — not of the URL grammar. That is a different
thing from the value's TYPE, which is a property of the CATALOG and is already checked, because
`loadAllowlist()` runs on this path anyway. `t` and `n` needed neither: both are decidable by a
pure, synchronous, database-free function, the same shape as `parseYear`, which is why they were
closed at the origin. Do not generalise "values need the catalog" from `f` to the others; that
reading is what kept `t` and `n` open for a milestone. Nor read the type check as licence to add a
data read here — the two costs are not comparable.

**The thresholds `f` is left to, stated plainly rather than assumed.**
`deploy/cloudflare/rate-limit.json` blocks a source IP past **10 requests per 10 s** per
`(ip.src, cf.colo.id)`, with a 10 s mitigation timeout — a sustained **1 req/s**. Four things
about it are easy to get wrong, and all four matter here:

- **The ruleset holds exactly ONE rule, and that is asserted before anything reads it.**
  `cloudflare-apply.sh` PUTs the file with `--data @"$file"`, so its bytes are the request body
  and every entry in `rules` ships. Each check reads one rule; appending a second — a second
  expression, a second threshold, a second action — once left all fifteen of them green, because
  they indexed `rules[0]` and nothing counted. Since #126 the first rule's expression is
  genuinely hard to weaken, which makes *appending* one strictly easier than weakening it. The
  constraint is "exactly one" rather than "every rule satisfies the same checks" because the
  checks do not divide per rule — coverage is a property of the union of them, exclusion of all
  of them — and **nobody has established how two rules in the `http_ratelimit` entrypoint
  compose** against this zone. Measure that, record it here, and only then split the checks;
  until someone does, the gate states what it knows.

- **Its expression covers `/api/`, `/explore`, all four entity prefixes and the four
  `*/opengraph-image` paths — and nothing else** (#83, widened to three entity prefixes by #113
  and to `/route/` by #117).

  ```
  (starts_with(http.request.uri.path, "/api/")
   or starts_with(http.request.uri.path, "/explore")
   or starts_with(http.request.uri.path, "/route/")
   or starts_with(http.request.uri.path, "/airport/")
   or starts_with(http.request.uri.path, "/carrier/")
   or starts_with(http.request.uri.path, "/aircraft/")
   or ends_with(http.request.uri.path, "/opengraph-image"))
  ```

  `/api/pivot` and `/explore` carry the identical residual `f` axis — the API route behind the
  *thirty-day* `PROJECT_CACHE`, the HTML page behind an hour of `HTML_CACHE` — and a card is a
  DuckDB query plus a rasterize with no warm path at all (§ The OG cards). It shipped matching
  `/api/` alone, so for a milestone `/explore` had no edge limit while this same file said the
  `f` axis was left to the edge *deliberately*: the reasoning was load-bearing on a rule that did
  not cover the path it named.

  **The last clause is a BACKSTOP, not load-bearing.** All four `opengraph-image.tsx` routes sit
  under an entity prefix, and since #117 all four prefixes are matched — so the clause matches
  nothing they do not already match. It is kept because that redundancy holds only *while* all
  four prefixes stay covered: it costs one clause, it survives a future narrowing of any one of
  them, and the cards are the most expensive request on the site.

  > ⚠️ **The redundancy is checked against every spelling Next accepts, not just this app's.**
  > Next generates a card from `opengraph-image` with a `.js`, `.ts` or `.tsx` extension, and the
  > check globbed `.tsx` alone — so a fifth card at `/watch/[preset]/opengraph-image.ts` left the
  > suite green, at which point this clause silently becomes load-bearing and the paragraph above,
  > the test's own docstring and the `description` that ships to the zone are all false together.
  >
  > ⚠️ **A clause that is redundant today gets retired by accident tomorrow unless a test names
  > it.** Deleting the card clause leaves every path-coverage assertion green, because the
  > prefixes cover those paths too — so coverage is not the property. The subset is:
  > `test_the_og_cards_stay_covered_by_their_own_clause_when_the_entity_prefixes_are_struck_out`
  > strikes the `starts_with` clauses out of the expression and re-asks. Mutant run: deleting the
  > clause fails that test and nothing else in the file.

  **The three entity prefixes are there for a REFUSED filter value.** `?y=` on `/airport/:code`
  (M7 Task 9), `?type=` on `/carrier/:code` and `?carrier=` on `/aircraft/:name` (#106) are
  canonical KEYS, so a value the server refuses is not stripped by the key gate — the page
  renders in full under `no-store`. `no-store` means the CDN keeps nothing, so every repeat is
  another origin render, and the value space is unbounded, because failing the value rule does
  not make the KEY unknown. Measured on a served build, warm, three samples each:

  | request | shape | `time_total` |
  |---|---|---|
  | `/carrier/DL?utm_source=x` | 307 strip — unknown key, refused at the gate | 0.9–1.6 ms |
  | `/carrier/DL?type=NOPE-1` | 200 `no-store`, full render | **82–104 ms** |
  | `/carrier/DL?type=<200 random bytes>` | 200 `no-store`, full render | **103 ms** |

  Roughly **90× the request it replaced.** This is the ORIGIN axis, not the cache-key axis: the
  cache-key family *is* closed, because a refused value is never stored under any spelling.

  **`/route/` is there for a 404 space, not a filter value** (#117). It is the one entity path
  with `keys: NO_KEYS` (`lib/canonicalQuery.ts`), so it has no refused-value family at all — the
  axis the three prefixes above were added to close does not exist here. Its residual is an
  unbounded 404 space instead: an unknown pair is a `no-store` 404 that runs the reverse lookup
  **three times** — proxy, page, then `not-found.tsx`'s reason (`proxy.ts:750`) — with no CDN
  absorption, three runs of the 8 ms lookup plus three dimension-only probes (§ What the proxy's
  query actually costs).

  **It is CHEAPER per miss than the family #113 closed, and BROADER in surface** — say both, and
  do not collapse them into "worse". A refused `?type=` renders the whole carrier page at
  82–104 ms; a `/route/` miss is roughly a third of that. What makes it worth covering is not
  cost per request but the shape of the space: `/carrier/:code` has a refused-value gate in front
  of it and its family is unbounded in the VALUE, all of it under one path that a CDN could in
  principle key on, whereas `/route/` has no gate at all and every miss is a DISTINCT PATH — so
  the family is unbounded per-URL and uncacheable per-URL. Different door, same room.

  **The rule matches a PATH, so it matches those prefixes' cached 200s along with it.**
  Cloudflare's `http.request.uri.path` excludes the query string, so neither residual — the
  refused-value family on three prefixes, the 404 family on `/route/` — can be addressed apart
  from its cacheable siblings, and the rate-limiting phase counts cache HITs. A real visitor
  clicking through entity pages therefore draws on the same 10-per-10 s bucket as `/api/pivot`.
  That is affordable for one measured reason: **an entity page view is exactly ONE request
  against this rule.** `DataTable` emits a plain `<a href>` (`components/DataTable.tsx:78,93`),
  `TopBar` pins `prefetch={false}` on both its `<Link>`s, and every asset the page pulls is under
  the excluded `/_next/`. MEASURED 2026-08-27 against the served `/route/JFK-LAX` — the
  highest-traffic, most-shared page type, and the one #117 brought inside the rule:

  | what one page view fetches | count | slots spent |
  |---|---|---|
  | the HTML document itself | 1 | **1** |
  | `/_next/` subresources — 8 `.js` + 1 `.css` + 4 `.woff2` | 13 | 0 — excluded prefix |
  | `/favicon.ico` | 1 | 0 — matched by no clause |
  | `og:image` → `/route/JFK-LAX/opengraph-image` | 1 | unfurlers only, not a page view |

  **The counting rule is DISTINCT URLs across the body and the `Link:` response header.** State
  it, because three plausible methods give three different answers and only one of them is the
  number of requests a browser makes. The four `.woff2` appear in the header as `rel=preload`
  AND in the body inside the RSC flight payload as React `:HL[…,"font",…]` hint records, so they
  are not header-only; what misses them is counting `src=`/`href=` *attributes*, which also
  double-counts the one chunk present as both `<script src>` and a preload `<link href>`. 13 is
  the distinct-URL figure, and it is the only one of the three that means anything.

  The page additionally renders **10 `<a>` tags** — 8 plain anchors (5 `/carrier/`, 2 `/airport/`,
  1 `/explore`) plus 2 emitted BY `<Link>` (`/` and `/watch`, from `TopBar.tsx:29,76`). A browser
  fetches none of them on view. That is a separate inventory from the subresources above, and it
  OVERLAPS the `<Link>` count rather than adding to it: the document serializes **5 `<Link>` refs
  against 5 `"prefetch":false` props** — 1:1, so none takes the prefetching default — of which
  only those **2 render on a 200**; the other 3 sit inside the not-found boundary subtree and are
  never emitted on a successful page view. No `rel="prefetch"` and no `_rsc` appear anywhere.

  Putting a prefetching `<Link>` on an entity page spends a second slot per view and falsifies
  this paragraph **silently**: nothing renders differently, and no render-based test can see it,
  because `prefetch` leaves no attribute on the emitted `<a>`.
  **`app/src/prefetchPolicy.test.ts` is what holds the property** — it reads every `.tsx`
  importing `next/link` and asserts by SET EQUALITY that no `<Link>` takes the prefetching
  default, so its exception list can only ever shrink. That list is EMPTY, which is what makes
  the rule absolute rather than absolute-except-for-a-list.

  **What is left out is left out on purpose, and widening is the mutant to fear.** `/_next/`
  assets are immutable, and a single real page load asks for more static chunks than 1 req/s
  allows, so `starts_with(path, "/")` would throttle every genuine visitor while still passing
  any check that merely looks for `"/api/"` in the string. Since #117 the rule matches all four
  whole entity prefixes, which makes `/_next/`'s exclusion the load-bearing one, and
  `pipeline/tests/test_cloudflare_desired_state.py`'s `UNCOVERED` list is the only thing
  asserting it. That file therefore *evaluates* the expression against named paths in **both**
  directions rather than matching substrings of it, and both directions are needed: mutating the
  expression to `starts_with(path, "/")` leaves the coverage test **green** and is caught only by
  the exclusion test, while adding `starts_with(path, "/_next/")` turns the exclusion test red on
  `/_next/static/chunks/main.js`. Both mutants were run.

  **One fixture per SUBRESOURCE FAMILY, because a path predicate reads a segment and an
  extension and has no third axis.** A single `/_next/` path stands for a whole tree and bounds
  only itself. The families, read off the production build rather than assumed:

  | family | the narrowing a lone `.js` fixture misses |
  |---|---|
  | `/_next/static/chunks/*.js` | — |
  | `/_next/static/chunks/*.css` | `ends_with(".css")` |
  | `/_next/static/media/*.woff2` | `ends_with(".woff2")`, `starts_with("/_next/static/media/")` |

  These are the three families the 13 subresources counted above fall into.

  **The `.css` shares its directory with the `.js`** — there is no `/_next/static/css/` — so
  segment and extension are two *independent* axes, not one, and a fixture set varying only the
  filename covers neither. The `.woff2` faces come from `next/font/google`
  (`app/src/app/layout.tsx:2`). With only the `.js` fixture present, each narrowing in the
  right-hand column passed **every** test in that file while pulling a real visitor's asset
  fetches into the 10-per-10 s bucket; `ends_with(".woff2")` alone makes a page view **five**
  slots, which falsifies the one-slot arithmetic this section's affordability argument rests on.

  **The mutant, stated so it reproduces.** Adding one of those clauses to the disjunction turns
  the *exclusion test* red, and the failure names the fixture that caught it. Drop that fixture
  and re-run the same mutant and the *exclusion test* goes green — that, and not a claim about
  the suite, is what makes the row necessary. The suite does not go green: the substitution sweep
  reddens on the same expression for its own reason, because a clause with no `COVERED` fixture
  under it is unbounded whatever it excludes. Two tests, two properties; do not collapse them
  into "drop the fixture and the mutant passes", which is false and is falsifiable in one
  command.

  Filenames in the fixtures are **structural, not measurements** — the real ones are per-build
  content hashes (`chunks/0cz1d0mv5g_q7.js`), so a pinned hash would rot on the next build with
  nothing forcing a re-measure. The segment and the extension are the load-bearing part.

  **Each asset family is bound to an authority outside the fixture table — the ones that EXIST.**
  Neither authority enumerates what a build emits, so a genuinely new family is not forced into
  the table by them, and saying otherwise would claim more than the gate delivers. What does
  hold: adding any clause to the expression without a `COVERED` fixture under it reds the
  substitution sweep, which requires every clause to have one (verified with `ends_with(".svg")`,
  `ends_with(".ttf")`, `starts_with("/_vercel/")` and `starts_with("/_next/static/webpack/")` —
  each dies there). So a new family cannot be brought *inside* the rule unnoticed; it can be
  emitted by a build and go unlisted here, and that residual is real. `app/smoke.sh` greps the
  served HTML for the stylesheet's href and pins
  `^/_next/static/chunks/.+\.css$` — an independent, served-vantage confirmation that css and js
  share `chunks/`. The fonts have **no** smoke equivalent, which is why the same test asserts the
  other direction instead: something under `app/src` imports `next/font`, therefore the
  `media/*.woff2` family exists, therefore the table must carry a row for it. Both halves are
  asserted, so if the app stops importing `next/font` the test says to remove the row with it
  rather than leaving a fixture excluding a family nothing emits.

  > ⚠️ **Which rows are enforced, measured by deleting each and running the file.** Eight of the
  > nine are individually necessary, bound to two different things. The three `/_next/` rows are
  > bound to what the app **emits** (above). `/`, `/watch`, `/watch/gauge`, `/sitemap.xml` and
  > `/robots.txt` are bound to what it **serves**: every route `QUERY_ROWS` declares that the
  > expression does not match must be listed here, so a new page route joins the rate limit or
  > joins this table and cannot quietly do neither. `/search` is the single exemption, carrying
  > its reason beside the name — it is deliberately outside both, and listing it would assert the
  > opposite. **`/favicon.ico` alone is deletable with the file green**: not a declared route, not
  > an asset family, held by review. One row, named.
  >
  > The three asset rows carry one requirement more: each must be separated from its neighbours
  > by a path **segment** or an **extension**, so a fourth row cannot be another `chunks/*.js`
  > that looks like coverage and adds none. That narrow candidate space **is** the test —
  > allowing arbitrary affixes makes it satisfiable by any two distinct strings, which is a
  > recorded mutant. It over-rejects a `/_next/` route that is not `dir/file.ext` (`/_next/image`
  > is the live example) and fails closed.

  **A fixture for a PREFIX must differ in the SUFFIX too, and every prefix needs two.** The same
  rule on the coverage side. One fixture under a prefix does not bound the prefix, it bounds that
  fixture: `starts_with(path, "/route/JFK-LAX")` satisfies every assertion the known pair makes
  while bounding none of the 404 family the clause exists for, and `ends_with(<any suffix the
  fixtures share>)` fails the same way from the other side. #117 established this on `/route/`;
  the other five clauses carried one fixture each until #129. **Measured against those
  pre-#129 tables — not against the tables as they now stand — 71 single-literal substitutions
  dropped part of what the clause they replaced matched and passed every test in the file** —
  `ends_with("/pivot")` for `/api/`, `ends_with("A")` for `/airport/`,
  `ends_with("L")` for `/carrier/`, `ends_with("8")` for `/aircraft/`. Each leaves the origin
  exposed on what the real prefix covers and the literal does not.

  **They were LOSSY, and only 16 of those 71 were "strictly less".** The other **55 were
  incomparable** — they drop part of the clause's family *and* pick up paths it never matched, so
  `ends_with("/pivot")` also answers for `/anything/pivot`. All four named above are in the 55.
  The conclusion is identical for both groups, because the axis that matters is what a
  substitution DROPS; the distinction is kept because calling them all subsets is a claim about
  the other 55 that is simply false. Those three counts describe the state #129 closed and are
  kept only as the evidence for the two-fixture rule; **they are not a current measurement, and
  the current one is not written down because the test computes it** — every lossy substitution
  over the tables as they stand is refused, and a single escape reddens it.

  So each prefix now carries two rows that diverge immediately after it **and** end in different
  characters — `/api/health` beside `/api/pivot`, `/airport/ZZZZ` beside `/airport/SEA`,
  `/carrier/PA`, `/aircraft/CE-180`, `/explore/ZZZZ`. That pair kills both operator families at
  once: no `starts_with` longer than the prefix covers both, and no `ends_with` covers both,
  which leaves the empty literal — and that matches every path, so `UNCOVERED` refuses it.

  > ⚠️ **The property is gated, not measured once.**
  > `test_no_single_literal_substitution_can_make_a_clause_lossy` substitutes every prefix and
  > every suffix of every fixture, under both operators, into every clause, and requires every
  > **lossy** substitution — one that drops part of what the clause it replaced matched — to be
  > refused. A seventh clause added without its suffix-disjoint pair fails there, on the
  > substitution that proves it, rather than in whatever milestone next runs the search by hand.
  >
  > It also asserts **which** check refuses, per clause, and **which check that is comes off the
  > fixtures, never off the operator**. A clause whose `COVERED` paths no other clause matches is
  > held by the coverage table alone — dropping one of its paths breaks that table outright, and
  > all six prefixes are here. A clause whose every `COVERED` path is *also* matched by another
  > clause is invisible to the table, and is held instead by the rule that a clause must keep
  > covering the paths it matches. `ends_with("/opengraph-image")` is the one: **all four cards
  > sit under an entity prefix, so a narrowed card clause leaves the coverage table green.**
  > Keying that on the operator instead would encode today's expression as a law and refuse a
  > second suffix clause (`/twitter-image`, with its own fixtures) that is perfectly boundable.
  > Without the split, every guard but one is deletable with the suite green.

  **A narrowing may read only a signal the EDGE decides.** Narrowing the rule by anything the
  client chooses is a bypass, not an exemption. `and not any(http.request.headers["rsc"][*] == "1")` —
  drafted to spare React's own prefetches — is `curl -H 'RSC: 1'` away from disabling the rule
  outright, the same reasoning this file already records for `_rsc`. It is also unnecessary: every
  link to `/explore` in the app is a raw `<a href>`, and `TopBar` sets `prefetch={false}` on the
  two `<Link>`s a data page renders, with `TopBar.test.tsx` asserting it and
  `prefetchPolicy.test.ts` extending the same rule to every `<Link>` in `app/src`.

  > ⚠️ **Provenance is the property. The operator is not, and banning it fails in BOTH
  > directions.** Cloudflare spells every logical operator twice — `and`/`&&`, `or`/`||`,
  > `not`/`!` are C-like notations for the same operators with identical precedence — so a gate
  > written as a substring ban on `" and "` and `" not "` never sees the symbol form at all.
  > MEASURED against the shipped expression: `… && !(http.user_agent contains "bot")`, a total
  > bypass that any `curl -A` walks through, passed every test in
  > `test_cloudflare_desired_state.py`, while the safe `… and not cf.client.bot` was refused.

  `test_rate_limit_expression_reads_only_fields_whose_value_the_edge_decides` extracts every
  identifier an ASCII parser can see — dotted and **bare**, in either notation, in any case,
  anywhere in the expression — and refuses any that is not the path subject, an allow-list entry,
  an operator word, a boolean literal or an allow-listed function. The allow-list holds exactly
  one field, `cf.client.bot`: Cloudflare resolves it against the verified-bot list it maintains,
  keyed on network identity — reverse DNS validating that the source IP matches the requesting
  service, published IP and ASN blocks, or a Web Bot Auth signature — and a generic User-Agent
  pattern is rejected outright, so `curl -A Googlebot` cannot make it true. Cloudflare's own plan
  table agrees on the set: a free zone's rate-limiting expression may use `Path` and
  `Verified Bot`, and nothing else.

  **Dotted is not the whole field space, and lower-case is not the whole spelling.** Cloudflare
  has bare fields too, and one of them is client-choosable: `ssl`, true when the connection to
  the client is encrypted. The client picks its own scheme, so `and not ssl` limits plain HTTP
  alone and every `https://` client walks through — and a dotted-identifier extractor matches no
  part of it. Case is the same axis: an `[a-z]`-anchored extractor reads `HTTP.USER_AGENT` as
  nothing at all and reports the expression clean. Extraction is therefore case-insensitive and
  covers bare identifiers, while the strict matchers that ADMIT a clause stay case-sensitive —
  permissive where the gate refuses, strict where it admits, so both sides fail closed.

  **Named fields, never a `cf.` prefix.** `cf.` is a namespace, not a provenance guarantee, and
  one subtree settles it: `cf.tls_client_auth.cert_presented` is true when an mTLS client
  presents a certificate *valid or not*, while its neighbour `cf.tls_client_auth.cert_verified`
  requires a valid one — two adjacent fields, one validated and one not, which a prefix cannot
  tell apart. The same subtree holds `cf.tls_client_random`, the random bytes the client itself
  supplies. A field earns its place because someone established that the edge decides it and
  wrote the reason down beside the name.

  **POLARITY IS THE OTHER HALF OF PROVENANCE.** Reading only the field name misses it: the
  intended narrowing is `and not cf.client.bot`, and dropping the `not` inverts it into
  `and cf.client.bot`, which rate-limits **verified bots only** and leaves every curl, every
  unverified scraper and every ordinary visitor outside the rule entirely. That is a total bypass
  requiring no client action at all — the one-character sign flip of the exact edit #126 asks
  for — and because `Path` and `Verified Bot` are the only two fields this plan accepts, it sits
  inside the accepted vocabulary and would apply cleanly.

  **And the same check refuses `and not true`, which is `and false`** — the rule then matches
  nothing, on every path, and the edge limit is silently OFF. That is worse still than the sign
  flip, `true` is Cloudflare's own catch-all, and no field-provenance rule sees it: a boolean
  literal is not a field. What refuses it is the requirement that the negated thing be an
  allow-list ENTRY, not merely a well-formed identifier.

  So the admissible shape is `<path disjunction> [and not <edge signal>]*`, with each later
  conjunct required to be exactly that and nothing else. Two other shapes fall out of the same
  rule. `… && !starts_with(http.request.uri.path, "/route/")` deletes the whole unbounded 404
  family #117 added that prefix for, invisibly, because the test file's `_covered` models the
  expression as a pure disjunction of path clauses — so the evaluator is handed the disjunction
  alone. And `… and cf.client.bot or cf.client.bot` parses as `((A) and X) or X`, since `and`
  binds tighter than `or`: true for a verified bot on **any** path, `/_next/` included.

  Two guarantees follow, and they are what keep the two tables above true statements. `UNCOVERED`
  is sound **unconditionally**, because every later conjunct is `and not <signal>` — so the whole
  expression is `A and X₁ and X₂ …`, a subset of `A`, and nothing outside the disjunction can be
  pulled in. That is a consequence of the shape rule, not of conjunction in general: a stray
  top-level `or` would break it, which is why one is refused. And `COVERED` reads "covered for
  every client that does not satisfy the narrowing" — a set no client can put itself into,
  precisely because a narrowing may read only an edge-evaluated field, negated.

  **And the other new axis, bounded but large: the newly CACHEABLE filtered URLs.** The entry
  above is about values that are *refused*. A value that RESOLVES is a cacheable 200, and #106
  multiplies the site's cacheable surface: 114 fact-present carrier codes x 111 admissible
  aircraft slugs (112 minus `CE-180`, which is ambiguous and therefore never cacheable) is 12,654
  URLs on `/carrier/:code`, and the same product again on `/aircraft/:name` — **25,308 new
  cacheable URLs**, against the 24,231 the site has today. It roughly doubles them, and both
  value sets are fully published in `sitemap.xml`, so enumerating the space needs no guessing.
  Each is an ~80 ms origin render on its first hit and again after every `s-maxage`, and the edge
  rule matches these paths since #113 — which caps how fast the space can be walked and does
  nothing about how large it is. Bounded, unlike the refused-value family above, and far
  cheaper per URL than an unbounded walk — but it is a real change in the shape of what a crawler
  can ask this box for, and by this section's own standard it belongs on the page rather than in
  someone's head.

  **Still uncovered, and named rather than implied: `/search`.** It is `no-store`
  *unconditionally*, so every request reaches the origin, over an attacker-chosen unbounded `q`.
  It is cheap per request — one resolver query, no render — which is why it was not folded in
  here, but it is the one remaining path with no cache in front of it and no limit on it.
- **The gate is on the SCRIPT, not on one file, and it reaches what the zone kept.**
  `cloudflare-apply.sh` PUTs three files with `--data @"$file"`, so all three are request bodies
  and the "every key ships" argument is the same for each. Each is now pinned by KEY SET, and two
  membership checks that could not see an insertion are gone. The tunnel's was the worst:
  `{"hostname": …, "service": "http://app:3000"} in ingress` passed with a shadowing entry
  *prepended* at index 0 — cloudflared is first-match-wins, so every production request went to a
  different service with the whole suite green. It is pinned by POSITION now. On the cache rule,
  `enabled: false` (edge HTML caching off site-wide), a foreign `http.host`, and an added
  `action_parameters.cache_key` all shipped ungated; the cache key matters here specifically,
  because leaving the residual `f` axis to the edge is an argument about what the CDN stores
  *under*.

  **And `success: true` is not agreement.** The API applies what it recognises and drops the
  rest without an error — measured on the `http_ratelimit` entrypoint, where a PUT updated the
  description and rules and ignored `name`. Every other gate here constrains what we SEND; the
  script now walks every scalar it sent and looks it up in the ruleset the response echoes back,
  which costs no extra request. Four things about that comparison are deliberate:

  - **It reports dropped-or-altered, never added.** Paths are enumerated from what was sent, so a
    field Cloudflare *adds* (`id`, `version`, a defaulted `ratelimit` member) is invisible to it.
    Forbidding unknown fields is the send side's job, by key-set equality. Two different questions.
  - **`name` is exempt.** The zone freezes a ruleset's name at creation and ignores it on every
    later PUT, so a divergence is not fixable by editing the file. Flagging it would halt the
    deploy with a remedy that cannot converge — and `cache-rules.json` is PUT first, against an
    entrypoint where nothing has been measured. It is reported as a note instead.
  - **`characteristics` is compared as a set**, because it is set-valued at the edge while `rules`
    is order-significant. Index comparison would turn a harmless reordering into two spurious
    drifts; comparing it whole is also the one place an *added* member is caught.
  - **Drift accumulates and fails once, at the end.** Exiting inside the PUT loop would halt at
    whichever file tripped — and the ordering makes that worst-case, since `cache-rules.json`
    goes first and carries no security control while `rate-limit.json` is second. The PUTs are
    idempotent, so applying all of them and failing once is strictly better than stopping half
    way. It reuses the DNS block's own `fail=0` … `[ $fail -eq 0 ]` shape.

  The tunnel PUT is excluded, and the honest reason is narrower than "a different envelope":
  the comparator enumerates paths from what was sent, so extra keys are tolerated by construction
  and four scalar leaves cannot pass vacuously. The reason is that nobody has established *where*
  that endpoint echoes the applied config — if `.result` is the configuration rather than an
  object containing `.config`, a correct apply reports four drifts. **The DNS check below is not
  a substitute:** it establishes that the hostname resolves to this tunnel and is proxied, and
  says nothing about what the tunnel routes it to.

- **Every path group shares ONE counter, not one each.** A rate-limiting rule counts per
  (rule, characteristics), and this is a single rule keyed on `(ip.src, cf.colo.id)` — so
  `/api/pivot`, `/explore`, a card and an entity page all draw on the same 10-per-10 s bucket.
  Since #117 that bucket is shared with ordinary browsing of all four entity page types,
  `/route/` included — the most-shared page type on the site, and the widest this coupling has
  been. **The accepted consequences, stated rather than hedged.** First and
  largest: this puts **24,226 of the 24,231 URLs `sitemap.xml` publishes (99.98%)** under a rule
  that blocks past 1 req/s per `(ip.src, cf.colo.id)` and counts cache HITs — 22,947 of them
  route pages. The **five** URLs left outside are `/watch` and its four presets. The quantity
  this paragraph is about is the ENTITY total against the sitemap total; a share computed from
  the route count alone answers a different question and understates the coverage. `robots.ts`
  disallows only `/search` and `/api/`, and calls the entity families "the crawl graph this
  milestone exists to open up" — so the published crawl surface and the rate-limited surface are
  now very nearly the same set. #113 brought the airport, carrier and aircraft families inside the
  rule; #117 brings the route family, and the route family is the site. A well-behaved crawler fetching faster than
  1 req/s per colo now gets 429s on the graph we publish for it. That is ACCEPTED here, not
  measured as harmful — no crawler has been observed tripping it, and no threshold change is
  justified until someone measures a real crawler's rate against this zone. **#126 stays open for
  that measurement**, which is its remaining half. The gate is no longer what stands in the way:
  `and not cf.client.bot` is admissible today (§ the narrowing rule above), because it is
  EDGE-evaluated rather than client-asserted and so is not the bypass the `RSC` header would have
  been. Admissible is not warranted — nothing about the threshold, the period or the mitigation
  timeout moves until a real crawler's rate against this zone is a number somebody has.
  Second, and much smaller: a visitor middle-clicking ten
  route links into background tabs inside ten seconds trips the rule and is blocked for ten.
  MEASURED
  2026-08-24 against the served site: 14 requests to `/route/JFK-LAX/opengraph-image` went
  `200`×9 then `429`×5, and the very next request — to `/airport/SEA/opengraph-image`, a
  different path — was `429` on its first try. That is the intended reading (one uncached-origin
  budget per IP, not one per surface), but it is a real behaviour change on `/explore`, whose
  page loads did not previously count against `/api/pivot`'s allowance. A visitor changing
  filters fast enough to make ten origin requests in ten seconds now trips a rule that used to
  see only the API half of that traffic.
- **A rate limit caps rate, not cardinality.** Even where it applies, 1 req/s is 86,400 distinct
  cache entries per day per IP, each a full pivot render. It bounds how fast the space can be
  walked, never how large the space is.

Smaller, and also open: a bare trailing `?`. WHATWG URL parsing gives
`new URL("http://h/watch?").search === ""` — byte-identical to what the query-less request
produces — so `proxy.ts` cannot distinguish `/watch?` from `/watch` at all, and no rule here can.
Whether a CDN keys the two separately is the CDN's business, not measured here; the point is only
that this gate structurally cannot answer it. At most one extra entry per path either way, unlike
everything above.

**`f` is declared repeatable.** `encode()` emits one `f=` per filter and `decode()` skips its own
duplicate check for `f`, so a multi-filter permalink — the product's core shareable artifact — is
a repeated key by construction. A blanket duplicate rule would have made every one of them
uncacheable, and `app/smoke.sh` carries a fixture for a repeated key.

**The redirect's `Location` is built absolute — `new URL(canonical.location,
request.nextUrl.origin).toString()` — never the bare relative string `canonical.location` alone.**
A relative `Location` 500s every redirect on a served build: `next/dist/server/web/adapter.js`
reads `Location` off the response `proxy()` returns and calls `new NextURL(redirect,
{ forceLocale: false, ... })` with no base argument, which throws `ERR_INVALID_URL` for any
relative string — true of any response carrying a `Location` header, not a
`NextResponse.redirect()`-specific behavior (that factory's own `validateURL()` forces its
argument absolute for the identical reason). It comes back relative on the wire regardless:
`next/dist/server/lib/router-utils/resolve-routes.js` calls `getRelativeURL(value, initUrl)`
unconditionally, for any redirect status including 307, on the header this function returns.
`initUrl` is built from the server's own bind config (or the bare incoming `req.url`) and reads
the request's `Host` header at all only when `experimental.trustHostHeader` is set — unset here —
so a differing `Host` cannot produce an absolute `Location` to a spoofed origin: both
`request.nextUrl.origin` (used to build the absolute value above) and `initUrl` (used to
relativize it back down) derive from the same server-resolved request, and the two can never
disagree. Measured directly, not merely traced: spoofing the incoming request's `Host`, and
separately its `X-Forwarded-Host`, to a domain this server was never configured with still
produced a bare relative `location: /watch` in all three cases.

Routing the canonical query back through a URL serializer is the one thing this file avoids
everywhere else, so **that it survives is now pinned, not assumed**. Measured against Node's own
URL for the `RESERVED` permalink (`app/smoke.sh` §2 — every reserved character this format has to
survive, in one filter value): `new URL("/explore?" + RESERVED, origin).toString()` is
byte-identical to `origin + "/explore?" + RESERVED`. It holds because the URL query
percent-encode set is only C0 controls, space, `"`, `#`, `<` and `>` — none of `: , % + -`. Every
other `Location` assertion on this branch used an escape-free URL and would have passed against a
serializer that mangled escapes; `app/smoke.sh` §15 now asserts the wire bytes of
`/explore?<RESERVED>&bogus=1` → `/explore?<RESERVED>`, which is also the only served-build check
that `/explore` — the one row with a non-empty `keys` set — 307s a junk key at all.

`new URL(loc, origin)` is an **open-redirect shape** — `new URL("//evil.com", origin)` is
`http://evil.com/` — and it is unreachable for two independent reasons, both now asserted rather
than left to luck. No `QUERY_ROWS` predicate can claim a `//`-leading pathname (each is an exact
`p === "/literal"` or an `entitySlugFromPath` prefix test anchored at position 0), so
`canonicalize("//evil.com", …)` is `clean` and mints no `Location` at all —
`canonicalQuery.test.ts`. And Next answers `GET //evil.com` with its own 308 to `/evil.com` before
`proxy()` runs — `app/smoke.sh` §15, on a served build.

**A request carrying the `RSC` header never reaches this gate — it is answered `no-store`
unconditionally, before `canonicalize()` runs.** `skipProxyUrlNormalize` (above) is what lets the
gate see `_rsc`, Next's own cache-busting query param appended to every RSC fetch
(`fetch-server-response.js`) — no row's `keys` lists it, so the gate used to 307 it away to the
bare URL, and Next's own RSC hash check (`experimental.validateRSCRequestHeaders`, default
`true`) then 307ed straight back with the correct hash: the two redirects alternated forever.
Measured on a served build: `/`, `/explore`, `/route/JFK-LAX`, `/carrier/DL`, `/airport/ORD`,
`/watch`, `/watch/gauge` and `/aircraft/737-800` all hit the redirect cap and never settled, while
`/search`, exempt from this gate entirely, settled in its one legitimate hop regardless. The fix
gates on the **header**, not the query key: adding `_rsc` to a row's `keys` is the wrong fix,
because `_rsc` is attacker-choosable and Next validates it only when the `RSC` header is
present — a plain `GET /watch?_rsc=1…N`, no header, would sail through clean and long-cached,
reopening the exact unbounded-cache-key family this gate exists to close. Accepted cost: every
client-side navigation and prefetch (Next appends both `_rsc` and `RSC: 1` to each) always reaches
the origin instead of a CDN. Side benefit, not the reason for the fix: a shared CDN that ignores
`Vary` (Cloudflare, by default, honors only `Accept-Encoding`) can no longer serve a stored RSC
payload to a plain document request.

**`/explore` needs one more input than a key table can express:** junk *values* ride legitimate
keys, and `ExploreView` renders its "permalink can't be read" page as a **200**, so `?d=junk1…N`
was an unbounded family of cacheable error pages. Its cacheability now requires `decodeRequest()`
to succeed — the codec AND the value bounds above, in one call. Bare `/explore` is therefore
`no-store`: `decode("")` throws `missing required key 'v'`, and that URL has always been the
error page, and nothing links it: `TopBar` links `/` and
`/watch`, the front door links the full sample permalink, and `app/sitemap.ts` has no `/explore`
entry. `/api/pivot` and `/search` are declared exempt: the first answers 400 + `no-store` in its
own handler, and the second is `no-store` unconditionally, so neither has a cache entry to
pollute.

### `/_next/image` renders whatever path it is handed, so it is handed none of ours

The image optimizer is not a static-asset route. For any `?url=` that `images.localPatterns`
admits, `fetchInternalImage` calls the server's **own request handler** —
`handleRequest(mocked.req, mocked.res, parseReqUrl(href))`,
`node_modules/next/dist/server/image-optimizer.js` — so the page renders in full, DuckDB reads
included, and the buffer is refused for not being an image only afterwards. With no `images`
block every local path is admitted by construction: *"if the user didn't define localPatterns, we
allow all local images"* (`shared/lib/match-local-pattern.js`).

That is the cost class #113, #117 and #172 closed, reached through the one prefix the edge
deliberately leaves out. `deploy/cloudflare/rate-limit.json` excludes `/_next/` because a single
real page view asks for more static chunks than 1 req/s allows, and under it every distinct
`url=` value is its own CDN key that misses — `cf-cache-status: BYPASS` on every one of them,
measured against production 2026-09-16.

**The rule: `images: { localPatterns: [] }` (`app/next.config.ts`).** The app imports
`next/image` nowhere, so the endpoint serves nothing this product needs.

MEASURED on a served build 2026-09-19, with probes on `proxy()` and on `db.ts`'s `connect()` —
these counts are the probe's, not an inference from response timing:

| request | proxy invocations | DuckDB connections | response |
|---|---|---|---|
| `GET /airport/SEA` (control) | 1 | 24 | 200, the page |
| `?url=/airport/SEA`, **before** | 2 — `/_next/image`, then `/airport/SEA` | **24** | 400 `The requested resource isn't a valid image.` |
| `?url=/explore`, **before** | 2 | 3 | the same 400 |
| `?url=/nope`, **before** | 2 | 0 | the same 400 |
| `?url=/airport/SEA`, **after** | 1 | **0** | 400 `"url" parameter is not allowed`, 30 bytes |

**The status is 400 either way, so the body is the only thing on the wire that says which refusal
happened.** `"url" parameter is not allowed` comes from `validateParams`, before anything is
fetched; `The requested resource isn't a valid image.` comes from `imageOptimizer`, after the
inner render came back. Both are plain-text bodies written with `res.body(...)`, never JSX, so
the apostrophe in the second is a raw U+0027 on the wire rather than `&#x27;`. `app/smoke.sh`
§ 8d asserts both directions on two subjects; a status assertion is deliberately absent, because
it stays green through the whole defect.

**`images: { unoptimized: true }` was measured too, and is the weaker of the two.** It makes
`next-server.js` `render404` the request before `validateParams` runs, which also takes the
DuckDB reads to zero — but that 404 is a render of the app's 404 page (`/_not-found` carries
`export const dynamic = "force-dynamic"`, so per-request) on **every** `/_next/image` request,
where `localPatterns: []` answers 30 bytes of plain text having rendered nothing.

**What this does not close.** `server/config.js` appends `/_next/static/media/**` and
`/_next/static/immutable/media/**` to whatever `localPatterns` array it is given. The append is
unconditional — `[]` is not empty by the time `hasLocalMatch` reads it — so static imports keep
working, and a `?url=` under those two prefixes still reaches the handler. What that costs is
measured on the same build rather than assumed: `?url=/_next/static/media/nope.woff2` fires two
proxy invocations and **zero** DuckDB connections, and the inner path it reaches is the static
one, whose direct response is Next's own 9-byte plain-text `Not Found` — no page render at
either hop. The family is unbounded in cardinality and flat in cost, which is the same shape
`/_next/` already had when it was left outside `rate-limit.json`, so nothing about that exclusion
changes here.

### The gap: a **5xx** still gets a long-cached header

CLAUDE.md's rule is *"404s get `no-store`"* and that is deliberately narrow. **A 500 does
not.** The proxy resolves the pair, writes the long cache, and only then does the page throw
— `dataAsOf()`, `loadAllowlist()`, `runPivot()`, or an OOM. Measured against a served build
pointed at a deliberately broken database, **before** the probe below:

| URL | Status | `Cache-Control` |
|---|---|---|
| `/route/JFK-LAX` (catalog view missing) | **500** | `public, s-maxage=2592000, stale-while-revalidate=86400` |
| `/explore?…` (same) | **500** | `public, s-maxage=2592000, stale-while-revalidate=86400` |
| `/api/pivot?…` (same) | 500 | `no-store` — the handler owns its own header |
| `/route/ZZZZ-LAX` (same) | 404 | `no-store` — unaffected |

RFC 9111 § 3 lets a shared cache store a 500 that carries an explicit `s-maxage`, so this was
a real exposure on the headline SEO-canonical URL, not a technicality.

**A broken database is not the only way in.** Every row above needs one; the `f` axis does not.
A filter value that cannot be cast to its dimension's column type — `f=op_airline_id:2T%20%281%29`,
`f=distance_group:99999`, `f=route:99999999999-99999999999` — decodes cleanly, passes every
origin-side bound, and throws inside DuckDB at execution time, against a **completely healthy
database**, from one unauthenticated GET. `proxy.ts` disclaims exactly this case in
`isExploreCacheable`'s own comment (*"NOT extended to `runPivot()` throwing after `decode()` has
succeeded"*), and it is the reason a filter value is type-checked at render time rather than left
to the query: the check runs inside `decode()`, which the proxy already calls, so the throw moves
from `runPivot()` to `decode()` and the header becomes `no-store` before it is ever written.
§ "What this does not close" carries the per-type measurements; `app/smoke.sh` § 15b pins the
behaviour on a served build.

**This is not fixable from the proxy alone.** The same shape is true of `/explore` and of every
entity page: the proxy cannot see the downstream status, and (see below) a Server Component
genuinely cannot set a response header — there is no place left that knows both "this is a 5xx"
and "headers are still writable" the way `/api/pivot`'s route handler does, unless a page ALSO
becomes a route handler, which Part B below tried and could not do without discarding the page.

**All four entity pages carry it, and the exposure scales with how many ways a page can
throw.** `/airport` is the widest: its proxy resolution succeeds first and it runs three pivots
after that, each a way to throw under a header already committed. Collapsing it from six pivots
to three (the either-endpoint filter, above) narrowed that exposure without closing it — three
ways instead of six, not zero. What follows is as much of this as is honestly closeable: Part A,
plus a fallback that bounds every page's exposure window to an hour rather than a month, since
the full fix (Part B) is not reachable at all.

**Part A: `/explore`'s missing probe, closed.** Every entity page already
runs a real query (`resolve()`) before choosing a header, and already caught its own exception
— `isCacheable`'s `catch { return false; }` is what makes
`/route`, `/airport`, `/carrier` and `/aircraft` decline the cache when their
own proxy-side lookup throws. **`/explore` was the one branch that ran no query at all** — it
set the long cache unconditionally, with nothing to catch because nothing was attempted. That
is precisely why the table above shows `/explore?…` 500ing under a long-cache header: the
DB was broken (a missing catalog view), but the proxy's `/explore` branch never asked it
anything.

The fix (`app/src/proxy.ts`'s `isDataLayerHealthy()`) gives `/explore` the same shape as an
entity row: call `loadAllowlist()` — exactly what `ExploreView` calls first, before its own
try/catch, which wraps only `decode()`+`runPivot()` — and default to `no-store` if it throws.
Pinned by `app/src/proxy.test.ts`'s *"does not long-cache /explore when the proxy's own
data-layer probe throws"*, which mocks `loadAllowlist` to reject (same partial-mock shape as
`route.test.ts`/`page.test.tsx`, since this codebase has no fakes for the database itself).
Mutation-verified: changing the new `catch` to fall through to `true` (cacheable) turns that
one test red and no other — the untouched *"sets the project's Cache-Control on /explore"*
test, which runs the same code path against the real, healthy database, stays green under the
same mutant, which is what proves the new test isn't vacuous.

**What Part A does not, and by construction cannot, cover: a page-specific throw whose proxy
resolution already succeeded.** `resolveRoutePair`/`resolveAirportCode`/`resolveCarrier`/
`resolveAircraftSlug` each check dimension-table presence (`dim_airport`, `dim_carrier`,
`fct_segment_month`), not the pivot catalog — so a database broken by removing, say,
`mart_route_health` rather than `meta_pivot_dimensions` leaves every entity row's `resolve()`
succeeding while the page's own pivot still throws downstream, still under the long cache.
`/explore`'s own probe has the identical shape of blind spot one level up: `loadAllowlist()`
succeeding says nothing about `dataAsOf()` or `runPivot()`, which the page calls afterward.
Part A is a fail-safe on the query the proxy *already runs* (plus the one new query `/explore`
needed to have *a* query at all) — it was never going to be able to predict every way a page
can fail after its own resolution succeeds. That is what Part B evaluated: whether a
route-handler entry point, which owns its own `Response` and can catch what the page itself
throws, is small enough to ship for at least one page.

**Part B: the route-handler entry point, spiked and rejected — for a structural
reason, not a hard-to-reach one.** The plan was `/route/<pair>`, the simplest of the four entity
pages: give it a `route.ts` that runs the same resolution and rendering `page.tsx` does, catches
whatever throws, and returns a `Response` with its own per-outcome `Cache-Control` — closing the
gap completely for at least one page, the way `/api/pivot` already does for JSON.

**Measured, not reasoned about: it cannot be done for this page, full stop, and the reason is
Next 16 itself.** The obvious first shape — add `app/src/app/route/[pair]/route.ts` alongside
the existing `page.tsx`, so the page tree keeps rendering exactly as it does today and the
handler only wraps it — does not build:

```
$ next build   # app/src/app/route/[pair]/route.ts added, page.tsx untouched
Build error occurred
Error: Turbopack build failed with 1 errors:
./src/app
An issue occurred while preparing your Next.js app
Conflicting route and page at /route/[pair]: route at /route/[pair]/route and page at /route/[pair]/page
```

Next's own docs say the same thing in prose (`node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md`):
*"Route Handlers can be nested anywhere inside the `app` directory... But there **cannot** be a
`route.js` file at the same route segment level as `page.js`."* This is not a build
misconfiguration to work around — it is Next's routing table rejecting an ambiguous request
target, the same category of hard rule as "no two `page.js` at one segment."

**The only other shape — delete `page.tsx` and hand-render its tree from `route.ts`** — was ruled
out by the task's own exit condition before it was ever coded: a Route Handler is not part of
Next's page-rendering pipeline at all. Route Handlers are, in Next's own words, *"the equivalent
of API Routes"* (same doc) — they return a bare `Response`, with no access to a `layout.js`
ancestor, to `next/navigation`'s `notFound()`/`permanentRedirect()` (both throw a
digest-encoded error that only the page-rendering pipeline's error boundary interprets; a route
handler has no such boundary), to React Server Component streaming, or to the RSC flight payload
`AircraftMixChart` and every other Server Component on this page depend on being part of
(`docs/architecture/hosting.md` § "The SVG is emitted twice per response" — that duplication IS
the flight payload, and a route handler emits neither copy). Reimplementing all of that inside a
`route.ts` is not "the route-handler entry point catches a page-specific throw" — it is a second
rendering pipeline, parallel to Next's own, and the task brief's own exit condition rules that
out directly: *"If it cannot render the existing page tree without giving up layouts, streaming,
or the RSC payload... stop and take the fallback."* Both are given up by construction, not by a
weak implementation — so the second shape was never attempted, and per the brief's own scope
rule ("the spike may touch that one page and no other"), reaching for `layout.tsx` or a
hand-rolled document shell to claw either property back would itself have been the disqualifying
"outgrows that one page."

**Exit taken: the fallback.** `app/src/proxy.ts`'s `HTML_CACHE` constant is now
`public, s-maxage=3600, stale-while-revalidate=86400` (was `s-maxage=2592000`) — applied only to
the branches this file controls, `/explore` and the four entity pages. `/api/pivot`
sets its own header in its own route handler and is untouched, still `s-maxage=2592000`. The
sitemap and `robots.txt` have their own `proxy.ts` branch and get `PROJECT_CACHE`
(`s-maxage=2592000`), gated behind the same `isDataLayerHealthy()` probe as `/explore` — the
whole-branch final review found this branch had been left unconditional (see immediately
below), which was closed in the same fix wave that wrote this paragraph, not left as still-open.
Mutation-verified in `app/src/proxy.test.ts`: reverting `HTML_CACHE` to the old
30-day value turns 10 of the file's 33 tests red (every test asserting the exact `Cache-Control`
string on a 200 or a 308) with the rest — the `no-store` assertions and the pathname/raw-query
tests — staying green, which is the same "not vacuous" property Part A's mutant demonstrated: the
tests that should be insensitive to the header's *value* stay insensitive, and the ones that
should be sensitive to it are.

**Fix wave, final whole-branch review (F4): `/sitemap.xml` and `/robots.txt` reopened this exact
gap at 30 days, gated behind nothing.** The branch that sets `PROJECT_CACHE` on those two paths
originally did so unconditionally — no `isDataLayerHealthy()` probe, unlike `/explore`
immediately above it in the same file, despite `app/src/app/sitemap.ts` running four DuckDB queries via
`lib/sitemap.ts` (`app/src/lib/sitemap.ts`) and both `parseLastmod` and `dedupeAircraftBySlug`
throwing by design on malformed input. A broken data layer therefore 500ed `/sitemap.xml` — the
one URL the entire crawl graph is submitted through — under a 30-day shared-cache header, a
*worse* exposure than `/explore`'s one-hour `HTML_CACHE` window, not a smaller instance of it.
Fixed by gating the branch on the same `isDataLayerHealthy()` probe `/explore` already uses;
pinned by `app/src/proxy.test.ts`'s `it.each(["/sitemap.xml", "/robots.txt"])("does not
long-cache %s when the proxy's own data-layer probe throws", …)`, same partial-mock shape as
Part A's own test.

**`/watch`'s branch carries the probe from the start, because F4 above is exactly
the mistake a static, closed preset set invites a second time.** `/watch/:preset` has no
`ENTITY_ROUTES` row and no per-request database resolution to fail — `presetBySlug()` is a
lookup into a fixed four-entry map, not a query — which is precisely the "it takes no user
input" shape that let F4 ship unconditional. The branch (`proxy.ts`) still gates on
`isDataLayerHealthy()` regardless, because the allow-list only answers "is this URL
well-formed", never "is the page about to succeed" — `WatchPresetView` runs a real
`mart_route_health` query per request, same as `ExploreView`'s pivot. Pinned by
`app/src/proxy.test.ts`'s `"declines to cache /watch when the data layer is broken"` and its
`/watch`-index sibling, same partial-mock shape as Part A and F4's own tests. Mutation-verified,
two mutants against `proxy.ts` alone, `npm test -- proxy` run, then reverted: dropping
`&& (await isDataLayerHealthy())` turns exactly those two tests red; replacing the whole
ternary with the unconditional `HTML_CACHE` additionally turns `"gives an unknown preset
no-store"` red (three total), everything else green.

`/sitemap.xml` is
`export const dynamic = "force-dynamic"` (`app/src/app/sitemap.ts`), serves roughly 2.4 MB, and
costs ~45 ms of DuckDB per request under `Promise.all` — measured per query: routes 35.5 ms,
airports 39.0 ms, carriers 10.2 ms, aircraft 43.6 ms (the four run concurrently, so the total is
close to the slowest one, not the sum). The CDN cache key includes the query string, so
`/sitemap.xml?x=N` is an unbounded family of origin hits regardless of the `Cache-Control` value
on the canonical path — the identical reasoning that earned `/search` its unconditional
`no-store` rather than a per-outcome header (see the table above). The canonical-query gate
closes this one (§ One canonical key set per cacheable URL, above): `/sitemap.xml?x=1` is now a
307 to `/sitemap.xml` under `no-store`, so the family costs a ~200-byte redirect each instead of a
2.4 MB document and ~45 ms of DuckDB. The `q`-shaped exposure `/search` carries is unchanged and
unclosable by this mechanism, which is why that route is `no-store` unconditionally rather than
canonicalised.

**What the fallback actually buys, honestly stated:** the exposure window for a 5xx shrinks from
up to 30 days to up to 1 hour — origin load stays near zero because `stale-while-revalidate`
still serves from the edge while it revalidates, and a broken deploy now self-corrects within an
hour of being fixed rather than within a month. **It does not close the gap.** A 500 minted at
minute 0 of its hour is still a cached 500 for up to 59 more minutes, on the headline
SEO-canonical URL, same as before — this is a smaller number, not a different shape of bug.
CLAUDE.md's "The 5xx cache gap" item should be read against this section, not
as still-open in its original form: Part A closed one concrete scenario outright (a broken data
layer that /explore's own probe would catch), and Part B's fallback bounds the rest to an hour
instead of a month — the residual page-specific-throw case above is what remains, and the three
things named in the pre-Task-7 version of this section (a route-handler entry point; a per-page
Cache-Control mechanism, if Next ever grows one; a short `s-maxage`) are now one adopted (the
short `s-maxage`) and one measured-closed (the route-handler entry point, for this Next version,
for a page with a server-rendered chart) rather than three open options.

**The "say, `mart_route_health`" example two paragraphs above (§ "What Part A
does not... cover") from a hypothetical into a measurement, against `/watch/gauge`.** A database
copy with `mart_route_health` dropped — and `meta_pivot_dimensions`/`meta_pivot_measures`
untouched — leaves `isDataLayerHealthy()` (which only calls `loadAllowlist()`) reporting
healthy, so `proxy.ts` commits to `HTML_CACHE` before `WatchPresetView`'s `runPreset()` ever
touches the missing table. Measured on a served build: **`/watch/gauge` returns `500` with
`Cache-Control: public, s-maxage=3600, stale-while-revalidate=86400`** — a cacheable 5xx, not a
declined one. The counterpart mutant (drop `meta_pivot_dimensions` instead, leave
`mart_route_health` intact) correctly 500s under `no-store`, confirming the gap is specific to
what `isDataLayerHealthy()` does and does not probe, not a general failure of the branch. Closing
this fully would mean giving that probe a `mart_route_health`-specific query of its own — the
identical extra-round-trip-per-request tradeoff already declined for `/route` and the other three
entity pages, not a new decision this milestone makes differently. `app/smoke.sh`
asserts the measured behaviour as a known-open gap (§ "gap check: /watch/gauge against a database
missing mart_route_health"), the same way it does for `/explore` — except
that one is a gap CLOSED, and this one documents a gap still open.

## Server-side Observable Plot needs no bundler configuration

Charts render on the server: Plot draws into a jsdom `document` and the serialized SVG
is injected (`app/src/lib/chart/svg.ts`). The risk going in was that `jsdom` would need
`serverExternalPackages` the way `@duckdb/node-bindings` does — jsdom has dynamic requires
and native-ish dependencies, the same shape that broke the DuckDB build above.

**It does not.** Measured against Next 16.2.12 + Turbopack: `next build` compiled the server
bundle with jsdom and `@observablehq/plot` inlined, unchanged `next.config.ts`, and the
served build renders the SVG per request on a `force-dynamic` page. `serverExternalPackages`
was left at its existing two DuckDB entries. Recorded because the same component is mounted
on three more pages and should not re-litigate this.

The one thing that *was* required is a types-only dev dependency. jsdom ships no
declarations, and `next build` runs `tsc` after a successful compile, so the build fails
*after* reporting `✓ Compiled successfully`:

```
./src/lib/chart/svg.ts:1:23
Type error: Could not find a declaration file for module 'jsdom'.
'/…/node_modules/jsdom/lib/api.js' implicitly has an 'any' type.
```

`@types/jsdom` in `devDependencies` fixes it; `jsdom` itself is a production dependency
because it runs at request time.

**The two can sit a major version apart — `jsdom@^31` against `@types/jsdom@^30` — because
DefinitelyTyped publishes after jsdom does.** Exposure is minimal and deliberately kept that way:
`svg.ts` uses exactly `JSDOM` and `.window.document`, and nothing else in the app imports jsdom
at all. **A jsdom major is checked by comparing served `<svg>` bytes between the two builds**, since
the serializer is on the production render path: 30.1.1 and 31.2.0 emit identical markup across
the entity pages, `/watch` and `/explore`.

**`var()` colour tokens survive into the served SVG**, so `globals.css` stays the single
source for the ramp and no hex fallback is needed. Verified on a served build in *both*
forms, which are different code paths: a constant `fill: "var(--g3)"` and — the form the
stacked area actually uses — an ordinal colour scale whose `range` is `var()` strings.
The served bytes carry `<path fill="var(--g1)" d="…">` and `fill="var(--g5)"` verbatim.

**The SVG is emitted twice per response.** Once as markup in the HTML body and once,
escaped, in the RSC flight payload that follows it (`self.__next_f.push`) — measured by
counting occurrences in a served response. That is inherent to rendering into
`dangerouslySetInnerHTML` from a Server Component, not a bug, but it doubles the byte cost
of every chart. It is the number to watch as this component goes on more pages;
a trivial two-mark probe page came to 18,762 bytes.

Measured on the real shape — 136 months × 6 bands, which is what `/route` actually renders —
one chart serializes to **28,609 bytes**, so it costs about **57 KB per response** once the
flight-payload copy is counted. Mounting this on `/airport`, `/carrier` and `/aircraft`
does not multiply a rounding error.

**The jsdom document is created once for the module, not per call**, and the reason is worth
recording because the first implementation assumed the opposite. Plot never appends its output
into the document it is given: `plot.js:156` creates the root with d3's `creator("svg")` (the
document only resolves the namespace), and `plot.js:360` returns it still detached. Measured: a
shared document grew **0 bytes across 25 renders**. Sharing it takes a render from **8.59 ms to
3.93 ms** — `new JSDOM()` alone is **5.21 ms**, more than the entire plot — on a `force-dynamic`
page that pays this on every cache miss.

**`svg.test.ts` pins the no-accumulation property, and the obvious way to write that test
cannot.** Asserting `mark().length === first.length` — the byte length of the **returned,
detached node**, across repeated renders — does not see the regression: appending that node to
the shared document does not change the node's own `outerHTML`, so the one regression the test
names is invisible to it. Demonstrated rather than
inferred: a deliberately leaky renderer doing `document.body.appendChild(node)` returned 1,384
bytes on every one of 12 renders while `document.body` grew to **16,608**, and the test stayed
green.

It now observes the document, through `sharedDocumentFootprint()` — a narrow read-only probe
exported from `svg.ts` rather than the document itself, because exporting the document would
put a DOM type on that module's public surface (its whole point is that callers stay free of
them) and hand every future caller a writable handle to the one object whose emptiness *is* the
safety argument. The probe counts `head` **and** `body` children and measures
`documentElement.outerHTML`: an injected `<style>` in `<head>` leaks exactly as much as an
appended SVG. The test asserts both zero nodes and zero growth across 12 renders, and the leaky
renderer above turns it red. So a future Plot release that starts appending now fails a test
rather than leaking memory in an always-on process.

## React's `cache()` needs an active RSC dispatcher — unprovable by unit test

Each entity page's slug resolver is wrapped in React's `cache()`
(`resolveRoutePairForRequest` in `route/[pair]/page.tsx`, and its `/airport`, `/carrier`,
`/aircraft` siblings) so `generateMetadata` and the default page export — two separate calls
Next makes for the same request (`generate-metadata.md`'s own "Memoizing data requests"
section, which shows the identical `cache(async (slug) => …)` pattern) — dedupe the DB-backed
lookup instead of paying for it twice on every successful render.

**`cache()`'s memoization is conditional on something a Vitest test cannot construct.** Its
implementation (`app/node_modules/react/cjs/react.react-server.development.js:578`) reads the
current React dispatcher and, if none is active, calls straight through:

```js
exports.cache = function (fn) {
  return function () {
    var dispatcher = ReactSharedInternals.A;
    if (!dispatcher) return fn.apply(null, arguments);   // <- no dedup, ever
    ...
```

That dispatcher only exists while Next's RSC renderer is actually rendering a request. This
project's test suite calls `generateMetadata()` and each page's default export as ordinary
function invocations (`RoutePage(...)`, not `<RoutePage />` through Next's renderer) — the same
limitation `route/[pair]/page.tsx`'s own header comment already states for a different reason,
since these tests render through react-dom's client renderer to sidestep a separate problem
(awaiting a nested async Server Component reached via JSX). No dispatcher is ever active, so
`cache()` degrades to calling straight through on every test run — a call-count assertion here
would measure the test harness's own limitation, not whether the dedup happens in production.

**This is a new member of this file's "no unit test can catch that class" list** — the same
class `smoke.sh`'s own header enumerates (`__dirname` under Turbopack, `decodeURIComponent`
throwing, `process.chdir`, the DuckDB platform-switch `require`, Next's query normalization):
a real behavior difference between test and production that every unit test, by construction,
cannot see. `make app-smoke` does not currently assert a call *count* for this either — doing
so would need either an instrumented build or a request-level trace, neither of which this
script has — so the dedup is disclosed as unverified-by-this-suite rather than silently assumed
correct. What `make app-smoke` DOES prove, indirectly: every entity page renders and resolves
correctly under a real served request, which is the scenario `cache()` is wrapped around; a
`cache()` that threw or resolved incorrectly outside a dispatcher would surface there as a
broken page, not as a missing dedup.

## If the Dockerfile ever adopts `output: "standalone"`

Next's standalone output traces the module graph and copies only what it finds. **`sql/` is
not in that graph** — `render.ts` and `db.ts` read `sql/03_queries/*.sql` with `readFileSync`
at request time, and file reads are invisible to a bundler's tracer. A standalone image would
build and start cleanly and then fail every query with ENOENT on the first request.

The same applies to `upgauge.duckdb` and `data/parquet/`, for the same reason plus the
relative-path contract above. If standalone is adopted, `outputFileTracingIncludes` has to
name `sql/**` explicitly, and the data still has to be copied in by the Dockerfile.

Recorded here rather than in the branch's working notes because those are untracked and would
have taken this with them.

## Environment variables

The server (`app/src/lib/db.ts`) reads two, and a third — read through the one shared
`app/src/lib/siteUrl.ts` module, not re-declared per call site — backs the sitemap
(`app/src/app/sitemap.ts`, `app/src/app/robots.ts`), the four entity pages' canonical
`<link>` tags (`app/src/app/route/[pair]/page.tsx` and its `/airport`, `/carrier`, `/aircraft`
siblings), the `metadataBase` those pages resolve their `og:image` against
(`app/src/app/layout.tsx`), and the host printed on the card itself
(`app/src/lib/og/card.tsx`'s wordmark). Two more, read by `app/src/lib/health.ts`'s `identity()`, carry no functional
behaviour at all — they only label `/api/health`'s `build` field with which image and which
warehouse asset produced it. All five are optional — production sets none and gets the
defaults below, which are what the Portability test and the WORKDIR contract assume for the
first three, and what a local `next start` reports unchanged for the last two.

| Var | Default | What it's for | What breaks if it's wrong |
|---|---|---|---|
| `UPGAUGE_ROOT` | `process.cwd()` | The directory containing `data/` and `sql/` — anchors both `upgauge.duckdb`'s default location and every `.sql` file read (`sql/03_queries/*.sql`). Also passed to DuckDB as `file_search_path`, so the catalog's relative Parquet globs (`read_parquet('data/parquet/...')`) resolve against it regardless of the process's actual OS working directory. | Set to the wrong directory: every `.sql` file read fails with ENOENT, and every query against a Parquet-backed view fails with `IO Error: No files found that match the pattern "data/parquet/..."` — the exact failure the Portability test section above describes, just triggered by a bad env var instead of a bad `WORKDIR`. |
| `UPGAUGE_DB` | `${UPGAUGE_ROOT}/upgauge.duckdb` | Overrides the `.duckdb` file path directly, independent of `UPGAUGE_ROOT` — for a deploy that keeps the database file somewhere other than the repo-root default (e.g. a mounted volume). | Set to a path that doesn't exist or isn't a valid DuckDB file: `DuckDBInstance.create()` rejects and every route handler 500s. Note this does NOT relocate `data/parquet/` — that's still resolved via `UPGAUGE_ROOT`'s `file_search_path`, so pointing `UPGAUGE_DB` at a database file whose Parquet tree lives elsewhere still needs `UPGAUGE_ROOT` set to match. |
| `UPGAUGE_BASE_URL` | `http://localhost:3000` | The scheme+host every fully-qualified URL this app emits is prefixed with: every `<loc>` in `/sitemap.xml`, the `Sitemap:` line in `/robots.txt`, every entity page's self-referential `<link rel="canonical">`, **and** `app/layout.tsx`'s `metadataBase` — which is what turns each `opengraph-image` route's relative URL into the absolute `og:image` a crawler can fetch, and is a requirement rather than a nicety for exactly that reason. The card's own wordmark prints this host too, so a fork or a staging deploy shows its own. The sitemap protocol requires a fully-qualified URL, `sitemapEntries()` (`app/src/lib/sitemap.ts`) and the entity resolvers alike only ever return a site-relative path or a bare code, on purpose (CLAUDE.md's portability rule: no hardcoded hostname, Docker + env vars only) — a hardcoded `https://upgauge.shipman.dev` here is a Critical defect, not a shortcut. | Left at the default in a real deploy: the sitemap validates and crawls fine locally, and every entity page still renders, but every submitted `<loc>`, every canonical `<link>` and every `og:image` points at `localhost` — so a crawler resolves none of them, every canonical tag is wrong for wherever this is actually served, and every social preview resolves to a host only the rendering box can reach. Nothing goes red: the pages, the sitemap and the cards all still serve. |
| `UPGAUGE_BUILD_SHA` | `dev` | The git SHA the image was built from — `git describe --always --dirty --abbrev=7`, so an image built from a modified tree is labelled `a2020f0-dirty` and cannot pass itself off as the commit (`git rev-parse --short HEAD` reported the clean SHA regardless, and `image-smoke` compared against the same expression, so identity passed for an image whose contents were not that commit). One `IMAGE_SHA` variable in the Makefile feeds both the build arg and the expectation. Baked in as a Docker build arg and read by `app/src/lib/health.ts`'s `identity()`, reported verbatim in `/api/health`'s `build.sha` field. `dev` is also what a plain `next start` reports, unchanged, so local runs and the unit tests (`route.test.ts`'s `{ sha: "dev", warehouse: "dev" }` assertion) keep working without setting anything. | Left unset or wrong on a real deploy: `/api/health` still returns 200/`ok` — this var carries no correctness signal for the health check itself — but `make image-smoke`'s identity assertion (#15) now passes against a container that is not the build under test, which is the exact failure that gate exists to catch. A stale or blank SHA reported as healthy is indistinguishable from the right one until someone diffs it by hand. |
| `UPGAUGE_WAREHOUSE_TAG` | `dev` | The release tag (`warehouse-YYYY.MM`) whose `warehouse-YYYY.MM.tar.zst` asset (`upgauge.duckdb` + `data/parquet/`) is baked into this image, read the same way as `UPGAUGE_BUILD_SHA` and reported in `/api/health`'s `build.warehouse` field. | Wrong on a real deploy: `/api/health` reports a dataset provenance the image does not actually carry — a container built from `warehouse-2026.03` claiming `warehouse-2026.04` looks fresh to anyone reading the healthcheck, even though `DATA AS OF` on the served pages (read from the data itself, never this var) tells the truth regardless. This var is a label on the artifact, not a source of freshness — the freshness alert reads release `publishedAt` and the data's own `max(year_month)`, never this string ([pipeline.md § The freshness alert](pipeline.md#the-freshness-alert--the-thing-that-notices-exited-0-forever)). |

Neither of the first two is a substitute for the WORKDIR contract — they exist so the default
(WORKDIR == repo root, both vars unset) needs no configuration, while still giving an operator
an escape hatch if a deploy's directory layout genuinely can't match it. `UPGAUGE_BASE_URL` is
unrelated to that contract; it exists only because a fully-qualified URL cannot be built from a
relative path alone.

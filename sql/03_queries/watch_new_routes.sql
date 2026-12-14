-- Route Birth Tracker. RE-ENTRY, not first appearance -- and a CARRIER-ROUTE PAIR, not a route.
-- Both halves of that sentence are corrections; the name of this preset is the one thing about
-- it that overstates what it selects, and it is kept only because it is the product's.
--
-- p12_months_present = 0 is what "new" means here, and it is the whole of it: nothing filed in
-- the PRIOR 12-month window (asOf-23 .. asOf-12), something filed in the trailing one. TWO
-- claims do NOT follow from that, and this file's own header asserted both through M6.
--
-- 1. NOT "first appearance since 2015". This filter says nothing about the years before the p12
--    window, because mart_route_health carries no lookback beyond it. Measured on the 2026-09
--    warehouse: 165 of the 303 qualifying rows (54.5%) filed in at least one month BEFORE the
--    p12 window, and 18 of the 25 rows the page actually renders. Worst case 9E DTW-MBS -- 108
--    distinct months before that window, first filed 2015-01 -- which "first appearance since 2015"
--    presents as brand-new service. features.md's older reasoning ("a route flown in 2014 and
--    resumed in 2019 looks new") had the right failure mode and the wrong window: a route flown
--    in 2023 and resumed in 2025 looks new too, and that is more than half of these rows.
--
-- 2. NOT "new service nobody flew last year". THE GRAIN IS (op_airline_id, route_key_low,
--    route_key_high) -- one row per carrier per undirected route, never one row per route -- so
--    this filter is silent about every OTHER carrier on the same airport pair. Measured: 239 of
--    the 303 (78.9%), and 25 of the 25 rows this page renders, had a different carrier flying
--    that pair inside the p12 window. The #1 row is AS HNL-ITO, where HA, UA and WN filed
--    1,790,949 seats in that window -- 2.1x the subject's own trailing 12. AS DEN-SAN had SIX
--    other operators and 1.83M seats, 8.7x its own; AA FLL-LGA had four and 1.46M, 6.7x.
--
--    This one survived the fix wave that caught (1): "nobody flew last year" reads as the
--    accurate half of the old sentence and was carried over unexamined. Anything written about
--    this preset must name the carrier, or it is a claim about a route the query never made.
--
-- The converse limitation is unchanged: a pair that stopped and resumed WITHIN the p12/t12
-- windows has some p12 presence and is silently excluded. None of this is a bug this file's
-- WHERE clause could fix without a longer lookback than the mart computes; all of it is stated
-- on the page (ReEntryNote, app/src/app/watch/[preset]/page.tsx) rather than papered over.
--
-- Ordered t12_seats DESC so the biggest new entrants lead, not the smallest charter
-- filing, then on the mart's own grain so the ordering is total -- see the ORDER BY.
SELECT
    op_airline_id,
    route_key_low,
    route_key_high,
    lf_t12, lf_delta, gauge_t12, gauge_delta,
    capacity_delta, frequency_delta, completion_factor,
    t12_seats, t12_departures_performed, t12_months_flown, t12_quarantined_rows,
    health_score
FROM mart_route_health
WHERE route_key_low <> route_key_high
  AND p12_months_present = 0
--
-- ORDER BY carries the mart's whole grain -- (op_airline_id, route_key_low, route_key_high) --
-- as a tiebreak, because t12_seats alone is ONE column and rows tying on it AT THE LIMIT
-- BOUNDARY would otherwise come back in DuckDB's merge order rather than by the query. All
-- three columns, never the route pair alone: the grain is a carrier-route PAIR. watch_gauge.sql
-- carries the full rule and the measurement that proves route alone is not total.
--
-- Ties are real here: 5 tie runs covering 11 of the 303 qualifying rows, the largest of them
-- three routes across two carriers all filing exactly 5,320 t12 seats.
ORDER BY t12_seats DESC, op_airline_id, route_key_low, route_key_high
LIMIT $limit

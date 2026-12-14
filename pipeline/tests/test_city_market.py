"""dim_city_market -- the dimension that makes city_market_id legible.

The collapse has the same shape of trap as dim_carrier: the source is keyed by a
point-in-time seq id, and picking the wrong row surfaces a dead name.
"""

from __future__ import annotations

import json
from pathlib import Path

import duckdb
import pytest

from pipeline.dims import build_city_market_dim
from pipeline.fetch import latest_raw
from pipeline.lookups import MASTER_COORDINATE
from pipeline.stats import STATS_PATH

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture
def dim(tmp_path):
    path = build_city_market_dim(FIXTURES / "master_coordinate_sample.zip", tmp_path)
    return duckdb.connect(), path


def test_one_row_per_city_market_id(dim):
    con, path = dim
    dupes = con.execute(
        "SELECT count(*) FROM (SELECT city_market_id FROM read_parquet(?) "
        "GROUP BY 1 HAVING count(*) > 1)",
        [str(path)],
    ).fetchone()[0]
    assert dupes == 0


def test_names_are_never_null_or_blank(dim):
    con, path = dim
    bad = con.execute(
        "SELECT count(*) FROM read_parquet(?) WHERE name IS NULL OR trim(name) = ''",
        [str(path)],
    ).fetchone()[0]
    assert bad == 0


def test_city_market_id_is_an_integer(dim):
    """Unlike airport/aircraft codes, city market ids are true integers and are keyed on."""
    con, path = dim
    described = con.execute("DESCRIBE SELECT * FROM read_parquet(?)", [str(path)]).fetchall()
    types = {r[0]: r[1] for r in described}
    assert types["city_market_id"] == "INTEGER"


def test_ties_resolve_to_the_highest_seq_id(dim):
    """Market 30973 (CGQ) has two latest-airport rows with different names:
    seq 3097301 'Changchun, China' and seq 3097302 'Changchun\\Jilin City, China'.
    A nondeterministic pick would drift between builds and break the byte-identical gate.

    Unconditional: the fixture carries the real CGQ rows precisely so this can fail."""
    con, path = dim
    row = con.execute(
        "SELECT name FROM read_parquet(?) WHERE city_market_id = 30973", [str(path)]
    ).fetchone()
    assert row is not None, "expected market 30973 (CGQ) in the fixture"
    assert row[0] == "Changchun\\Jilin City, China"


def test_build_is_byte_identical_across_runs(tmp_path):
    """Same gate as every other artifact: the collapse must be deterministic."""
    import hashlib

    digests = []
    for name in ("a", "b", "c"):
        out = tmp_path / name
        p = build_city_market_dim(FIXTURES / "master_coordinate_sample.zip", out)
        digests.append(hashlib.sha256(p.read_bytes()).hexdigest())
    assert len(set(digests)) == 1, digests


# `master_coordinate_sample.zip` now carries the genuine CGQ rows (market 30973), so
# test_ties_resolve_to_the_highest_seq_id above exercises the tiebreak unconditionally --
# a real-extract duplicate of that assertion would be redundant. The one thing the fixture
# (84 rows) genuinely cannot stand in for is the full-corpus market count, so that alone is
# checked against the real extract, skipped the same way as
# test_invariants_against_real_data.py: green on a fresh clone/CI, load-bearing locally
# after `make fetch-reference`.
RAW_DIR = Path("data/raw")
_REAL_MASTER_CORD = latest_raw(RAW_DIR, MASTER_COORDINATE)


@pytest.mark.skipif(
    _REAL_MASTER_CORD is None,
    reason=f"no Master Coordinate download in {RAW_DIR} — run `make fetch-reference`",
)
def test_real_data_has_the_documented_market_count(tmp_path):
    """The builder, run on the newest Master Coordinate download, yields exactly the market count
    `make stats` recorded from the built warehouse.

    Bound to the generated artifact, not to a literal: the count tracks a LIVE upstream table and
    rises as BTS adds markets, and this test runs only where `data/raw/` is restored -- the nightly
    -- so a literal here goes stale where no pull request can see it. The drift stays loud: the
    artifact is diff-gated, so a new count is a `data-contract` red first. Additions are foreign
    markets at the top of BTS's sequential 371xx block; they can never join a domestic fact, and
    the dimension is a superset by design (this file's orphan test runs one-directional)."""
    recorded = json.loads(STATS_PATH.read_text())["measures"]["city_markets"]
    path = build_city_market_dim(_REAL_MASTER_CORD, tmp_path)
    con = duckdb.connect()
    n = con.execute("SELECT count(*) FROM read_parquet(?)", [str(path)]).fetchone()[0]
    assert n == recorded

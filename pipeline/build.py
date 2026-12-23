"""Build the whole warehouse from `data/raw/`, and prove the build is reproducible.

`verify_reproducible` is the M1 exit criterion: build everything twice from identical raw
inputs and compare every artifact byte-for-byte. If that fails, M2's "reproducible from
scratch via make" guarantee is already broken, and the failure is much cheaper to find here
than after a mart disagrees with itself.
"""

from __future__ import annotations

import hashlib
import shutil
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

import duckdb

from pipeline.dims import (
    build_aircraft_type_dim,
    build_airport_dim,
    build_carrier_dim,
    build_city_market_dim,
)
from pipeline.fetch import T100D_SEGMENT_US, Table, latest_raw
from pipeline.lookups import AIRCRAFT_TYPES, CARRIER_DECODE, MASTER_COORDINATE
from pipeline.normalize import (
    NormalizeError,
    _writer_connection,
    discover_raw_years,
    normalize_year,
)

FACTS_SUBDIR = "t100_segment"
DIMS_SUBDIR = "dims"
#: Artifacts the warehouse once wrote and now must not, keyed as `_digest_tree` keys them
#: (relative to the out dir). `build_all` deletes them; the freshness check does not count
#: them as staleness. The map is materialized by `make build` from the checked-in CSV, but
#: warehouse.yml builds IN PLACE over the previous asset's tree, so an asset can still carry one.
RETIRED_ARTIFACTS: frozenset[str] = frozenset({f"{DIMS_SUBDIR}/map_mainline_group.parquet"})


def _require(raw_dir: Path, table: Table) -> Path:
    """The latest download for a reference table, or a loud failure.

    Building a warehouse without one of these would silently orphan every join that uses it,
    which is worse than not building at all.
    """
    path = latest_raw(raw_dir, table)
    if path is None:
        raise NormalizeError(
            f"no raw download for {table.slug} — run `make fetch-reference` "
            f"(expected {table.slug}_YYYYMMDD.zip in {raw_dir})"
        )
    return path


def build_all(raw_dir: Path, out_dir: Path) -> list[Path]:
    """Normalize every cached fact year and build all four BTS-derived dimensions.

    Returns the artifacts written. Raises if anything required is missing.
    """
    raw_dir, out_dir = Path(raw_dir), Path(out_dir)

    years = discover_raw_years(raw_dir)
    if not years:
        raise NormalizeError(f"no fact years in {raw_dir} — run `make fetch` first")

    # Fail on missing references before doing any work, so a broken run doesn't leave a
    # half-populated warehouse behind.
    sources = {
        "airport": _require(raw_dir, MASTER_COORDINATE),
        "carrier": _require(raw_dir, CARRIER_DECODE),
        "aircraft_type": _require(raw_dir, AIRCRAFT_TYPES),
    }

    written: list[Path] = []
    facts = out_dir / FACTS_SUBDIR
    for year in years:
        # latest_raw, not any download: superseded ones are audit-only.
        zip_path = latest_raw(raw_dir, T100D_SEGMENT_US, year)
        normalize_year(zip_path, facts, year)
        written.append(facts / f"year={year}")

    dims = out_dir / DIMS_SUBDIR
    written.append(build_airport_dim(sources["airport"], dims))
    written.append(build_city_market_dim(sources["airport"], dims))
    written.append(build_carrier_dim(sources["carrier"], dims))
    written.append(build_aircraft_type_dim(sources["aircraft_type"], dims))
    for name in RETIRED_ARTIFACTS:
        (out_dir / name).unlink(missing_ok=True)
    return written


@dataclass
class ReproducibilityReport:
    artifacts: int = 0
    differing: list[str] = field(default_factory=list)

    @property
    def reproducible(self) -> bool:
        return not self.differing


def _digest_tree(root: Path) -> dict[str, str]:
    """sha256 of every Parquet file, keyed by path relative to `root`."""
    return {
        str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(Path(root).rglob("*.parquet"))
    }


def stale_against_fresh(fresh: dict[str, str], on_disk: dict[str, str]) -> list[str]:
    """Names at which an on-disk tree differs from a fresh build: missing, extra, or changed.

    A RETIRED artifact present only on disk is not staleness -- a fresh build deletes it, and
    the restored asset it came from predates the retirement. Exactly those names; any other
    extra file is still named.
    """
    on_disk = {k: v for k, v in on_disk.items() if k not in RETIRED_ARTIFACTS or k in fresh}
    return sorted(
        set(fresh) ^ set(on_disk)
        | {name for name in set(fresh) & set(on_disk) if fresh[name] != on_disk[name]}
    )


def _same_rows_from_another_writer(fresh: Path, on_disk: Path, scratch: Path) -> bool:
    """True when a different DuckDB wrote `on_disk` and it still holds exactly `fresh`'s rows.

    The Parquet encoding changes between DuckDB majors, so a published asset's bytes stop
    matching a fresh build the day the pin moves, with nothing wrong. Every Parquet file names
    its writer, so only that case is compared by content: both files are re-exported through
    this DuckDB's own byte-stable writer, which covers column names, types, values and row
    order. The SAME writer producing different bytes is drift, and is never excused here.
    """
    con = _writer_connection()
    try:
        writers, digests = [], []
        for name, path in (("fresh", fresh), ("on-disk", on_disk)):
            writers.append(
                con.execute(
                    "SELECT created_by FROM parquet_file_metadata(?)", [str(path)]
                ).fetchone()
            )
            export = scratch / f"{name}.parquet"
            # hive_partitioning off: only the fact paths carry `year=`, and the comparison is of
            # what the FILE holds.
            con.execute(
                f"COPY (SELECT * FROM read_parquet(?, hive_partitioning = false)) "
                f"TO '{export}' (FORMAT PARQUET)",
                [str(path)],
            )
            digests.append(hashlib.sha256(export.read_bytes()).hexdigest())
    except duckdb.Error:
        return False  # unreadable is stale, and the caller names it
    finally:
        con.close()
    return writers[0] != writers[1] and digests[0] == digests[1]


def verify_reproducible(raw_dir: Path, work_dir: Path | None = None) -> ReproducibilityReport:
    """Build twice from the same raw inputs and compare every artifact byte-for-byte.

    Reports rather than raises: a drifting build should name the offending artifact, not
    just fail.
    """
    raw_dir = Path(raw_dir)
    owned = work_dir is None
    work_dir = Path(work_dir or tempfile.mkdtemp(prefix="upguage-verify-"))
    work_dir.mkdir(parents=True, exist_ok=True)
    try:
        first, second = work_dir / "build-a", work_dir / "build-b"
        for target in (first, second):
            if target.exists():
                shutil.rmtree(target)
            build_all(raw_dir, target)

        a, b = _digest_tree(first), _digest_tree(second)
        differing = sorted(
            set(a) ^ set(b) | {name for name in set(a) & set(b) if a[name] != b[name]}
        )
        return ReproducibilityReport(artifacts=len(a), differing=differing)
    finally:
        if owned:
            shutil.rmtree(work_dir, ignore_errors=True)


def main(argv: list[str] | None = None) -> int:
    """`make verify`."""
    import argparse
    import logging

    parser = argparse.ArgumentParser(description="Build the warehouse and verify reproducibility.")
    parser.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    parser.add_argument("--out-dir", type=Path, default=Path("data/parquet"))
    parser.add_argument(
        "--verify", action="store_true", help="build twice and compare instead of building once"
    )
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(message)s")
    log = logging.getLogger("build")

    if not args.verify:
        for path in build_all(args.raw_dir, args.out_dir):
            log.info("  %s", path)
        return 0

    # A caller-owned work_dir so build-a survives the call: verify_reproducible only
    # deletes a work_dir it created itself (owned = work_dir is None), so passing our own
    # lets us compare its build-a against --out-dir below without rebuilding.
    work_dir = Path(tempfile.mkdtemp(prefix="upguage-verify-"))
    try:
        report = verify_reproducible(args.raw_dir, work_dir=work_dir)
        if not report.reproducible:
            log.error("NOT reproducible — %d Parquet artifact(s) differ:", len(report.differing))
            for name in report.differing:
                log.error("    %s", name)
            return 1
        log.info("parquet: %d artifacts byte-identical across two builds", report.artifacts)

        # The two throwaway builds above agree with each other, but that says nothing
        # about whether --out-dir (what `make build` and the database gate below actually
        # read) matches raw at all -- e.g. `make fetch` added a year and `make warehouse`
        # was never re-run. Link the gates: compare a fresh build from raw-dir against
        # what is actually sitting at out-dir, and name what differs.
        log.info(
            "parquet: comparing %s (on disk) against a fresh build from %s",
            args.out_dir,
            args.raw_dir,
        )
        fresh = _digest_tree(work_dir / "build-a")
        on_disk = _digest_tree(args.out_dir)
        stale = stale_against_fresh(fresh, on_disk)
        other_writer = [
            name
            for name in stale
            if name in fresh
            and name in on_disk
            and _same_rows_from_another_writer(
                work_dir / "build-a" / name, args.out_dir / name, work_dir
            )
        ]
        stale = [name for name in stale if name not in other_writer]
        if stale:
            log.error(
                "NOT reproducible — %d Parquet artifact(s) at %s differ from a fresh build of %s:",
                len(stale),
                args.out_dir,
                args.raw_dir,
            )
            for name in stale:
                log.error("    %s", name)
            return 1
        log.info(
            "parquet: %s matches a fresh build from %s (%d artifacts)",
            args.out_dir,
            args.raw_dir,
            len(fresh),
        )
        if other_writer:
            log.info(
                "parquet: %d written by another DuckDB, so compared by rows, not bytes",
                len(other_writer),
            )

        # Short-circuit on purpose: the database gate's marts are views/tables built FROM
        # this Parquet, so a drifting artifact here makes any database-gate result
        # meaningless — it would just be re-reporting the same drift one layer up. Only
        # run it once Parquet is proven reproducible AND proven to match --out-dir.
        from pipeline.marts import verify_database

        db_report = verify_database(args.out_dir)
        if not db_report.reproducible:
            log.error("NOT reproducible — %d database object(s) differ:", len(db_report.differing))
            for name in db_report.differing:
                log.error("    %s", name)
            return 1
        log.info("database: %d objects identical across two builds", db_report.objects)
        return 0
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())

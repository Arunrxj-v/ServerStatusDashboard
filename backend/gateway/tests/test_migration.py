"""Migration-vs-metadata structural consistency (the handwritten 0001 revision).

The Alembic revision must match ``Base.metadata`` exactly: tables, columns
(names/types/nullability), primary keys, unique constraints, check constraint
names, foreign keys and indexes.
"""

from __future__ import annotations

import sqlalchemy as sa

from app.db.migrations import run_migrations
from app.db.models import Base


def _snapshot(engine: sa.Engine) -> dict:
    insp = sa.inspect(engine)
    snapshot: dict = {}
    for table in sorted(insp.get_table_names()):
        if table == "alembic_version":
            continue
        columns = [
            (col["name"], str(col["type"]).upper(), col.get("nullable", False))
            for col in insp.get_columns(table)
        ]
        pk = insp.get_pk_constraint(table)
        uniques = sorted(u["name"] for u in insp.get_unique_constraints(table))
        checks = sorted(u["name"] for u in insp.get_check_constraints(table))
        indexes = sorted(
            idx["name"] for idx in insp.get_indexes(table) if not idx["name"].startswith("sqlite_autoindex")
        )
        fks = sorted(
            (tuple(fk["constrained_columns"]), fk["referred_table"], tuple(fk["referred_columns"]))
            for fk in insp.get_foreign_keys(table)
        )
        snapshot[table] = {
            "columns": columns,
            "pk": tuple(pk["constrained_columns"]) if pk else (),
            "uniques": uniques,
            "checks": checks,
            "indexes": indexes,
            "fks": fks,
        }
    return snapshot


def test_migration_matches_metadata(tmp_path):
    migrated_path = tmp_path / "migrated.sqlite"
    metadata_path = tmp_path / "metadata.sqlite"

    run_migrations(str(migrated_path))

    metadata_engine = sa.create_engine(f"sqlite:///{metadata_path}")
    Base.metadata.create_all(metadata_engine)

    migrated_engine = sa.create_engine(f"sqlite:///{migrated_path}")
    try:
        migrated = _snapshot(migrated_engine)
        created = _snapshot(metadata_engine)
        assert set(migrated) == set(created), (
            f"table sets differ: migration={sorted(migrated)} metadata={sorted(created)}"
        )
        for table in migrated:
            assert migrated[table] == created[table], (
                f"schema mismatch for table {table}:\n"
                f"  migration: {migrated[table]}\n  metadata:  {created[table]}"
            )
    finally:
        migrated_engine.dispose()
        metadata_engine.dispose()


def test_migration_is_idempotent(tmp_path):
    db = str(tmp_path / "again.sqlite")
    run_migrations(db)
    run_migrations(db)
    engine = sa.create_engine(f"sqlite:///{db}")
    try:
        tables = sa.inspect(engine).get_table_names()
        assert "credentials" in tables
        assert tables.count("credentials") == 1
    finally:
        engine.dispose()


async def test_migrate_on_startup_env_flag(db_path):
    """HOMELAB_GATEWAY_MIGRATE_ON_STARTUP=true builds the schema in lifespan."""
    from pathlib import Path

    from app.core.config import Settings
    from app.main import create_app

    assert not Path(db_path).exists()
    settings = Settings(db_path=db_path, migrate_on_startup=True)
    application = create_app(settings)
    async with application.router.lifespan_context(application):
        engine = sa.create_engine(f"sqlite:///{db_path}")
        try:
            assert "credentials" in sa.inspect(engine).get_table_names()
        finally:
            engine.dispose()

"""Programmatic Alembic migrations (used by the CLI, optional startup, tests)."""

from __future__ import annotations

from pathlib import Path

from alembic.config import Config

from alembic import command

# backend/gateway/app/db/migrations.py -> backend/gateway
GATEWAY_ROOT = Path(__file__).resolve().parent.parent.parent


def alembic_config(db_path: str) -> Config:
    cfg = Config()
    cfg.set_main_option("script_location", str(GATEWAY_ROOT / "alembic"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path}")
    cfg.set_main_option("file_template", "%%(rev)s_%%(slug)s")
    return cfg


def run_migrations(db_path: str) -> None:
    """Upgrade the database at ``db_path`` to head (idempotent)."""
    db_path = str(Path(db_path).expanduser())
    Path(db_path).resolve().parent.mkdir(parents=True, exist_ok=True)
    command.upgrade(alembic_config(db_path), "head")

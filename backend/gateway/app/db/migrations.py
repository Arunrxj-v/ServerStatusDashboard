"""Programmatic Alembic migrations (used by the CLI, optional startup, tests).

The migration scripts are shipped INSIDE the ``app`` package
(``app/alembic``) and located with :mod:`importlib.resources`, so the exact
same code works for:

- a source checkout with an editable install,
- a non-editable wheel install (``site-packages/app/alembic``),
- the Docker image (a wheel install into ``/usr/local/lib/...``).

No source-tree path or working directory is assumed.
"""

from __future__ import annotations

from importlib.resources import as_file, files
from pathlib import Path

from alembic import command
from alembic.config import Config


def alembic_config(db_path: str, script_location: str | Path) -> Config:
    cfg = Config()
    cfg.set_main_option("script_location", str(script_location))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path}")
    cfg.set_main_option("file_template", "%%(rev)s_%%(slug)s")
    return cfg


def run_migrations(db_path: str) -> None:
    """Upgrade the database at ``db_path`` to head (idempotent)."""
    db_path = str(Path(db_path).expanduser())
    Path(db_path).resolve().parent.mkdir(parents=True, exist_ok=True)
    # Anchor resource discovery to ``app.db`` — a package that exists ONLY in
    # the gateway distribution. ``files("app")`` is ambiguous: the gateway and
    # the telemetry-contract agent both install a top-level ``app`` package.
    # ``as_file`` yields the real directory for normal (unpacked) wheels and
    # extracts to a temporary directory for zipped imports.
    script_location = files("app.db").parent / "alembic"
    with as_file(script_location) as resolved:
        command.upgrade(alembic_config(db_path, resolved), "head")

"""Packaging test: the gateway wheel must contain the Alembic scripts.

A regression here means ``homelab-gateway migrate`` works from a source
checkout but fails for a real (non-editable) wheel install — the exact defect
that blocked deployment. The heavier end-to-end wheel-install verification
lives in ``scripts/verify_wheel_install.sh`` (run in CI).
"""

from __future__ import annotations

import shutil
import subprocess
import zipfile
from pathlib import Path


def test_wheel_contains_migration_scripts(tmp_path: Path) -> None:
    uv = shutil.which("uv")
    assert uv is not None, (
        "uv is required to build the wheel in this test (the project is uv-managed)"
    )
    project = Path(__file__).resolve().parents[1]
    result = subprocess.run(
        [uv, "build", "--wheel", "--out-dir", str(tmp_path), str(project)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, f"uv build failed:\n{result.stdout}\n{result.stderr}"

    wheels = list(tmp_path.glob("*.whl"))
    assert len(wheels) == 1, f"expected one wheel, got {wheels}"

    names = set(zipfile.ZipFile(wheels[0]).namelist())
    required = {
        "app/alembic/__init__.py",
        "app/alembic/env.py",
        "app/alembic/script.py.mako",
        "app/alembic/versions/__init__.py",
        "app/alembic/versions/0001_initial.py",
        "app/db/migrations.py",
    }
    missing = required - names
    assert not missing, f"wheel is missing migration files: {sorted(missing)}"

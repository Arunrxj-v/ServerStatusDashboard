"""Homelab Monitor gateway package.

Packaging note (read before touching the import below)
------------------------------------------------------
Both the gateway (this project) and the shared telemetry contract package
(``homelab-monitor-agent``, installed as a path dependency per ADR-002) use the
same top-level package name ``app``.  Only *one* of the two ``app/__init__.py``
files can win the top-level name in a given interpreter session, so this module
does two defensive things to make ``import app.models`` resolve to the agent's
canonical models no matter which one wins, and no matter whether the agent is
installed as a regular wheel (site-packages), an editable finder, or simply sits
on ``sys.path``:

1. it mirrors the agent's ``TELEMETRY_SCHEMA_VERSION`` constant (the single
   source for that constant lives in ``backend/agent/app/__init__.py``; the
   agent's own ``app.models.telemetry`` module does ``from app import
   TELEMETRY_SCHEMA_VERSION`` and must work either way), and
2. if this package wins the ``app`` name, it appends the agent's ``app``
   directory to its own ``__path__`` so that ``app.models`` resolves to the
   agent's models directory.

No business logic lives here; this is purely import plumbing.
"""

from __future__ import annotations

import os
import sys

__version__ = "0.1.0"

# Mirror of backend/agent/app/__init__.py (kept in sync by the contract owner).
TELEMETRY_SCHEMA_VERSION = 1


def _extend_path_with_agent_models() -> None:
    here = os.path.dirname(__file__)
    if os.path.isfile(os.path.join(here, "models", "telemetry.py")):
        return  # models are importable from this package already
    for entry in sys.path:
        if not entry:
            entry = os.getcwd()
        try:
            candidate_app = os.path.join(os.path.abspath(entry), "app")
        except OSError:  # pragma: no cover - exotic sys.path entries
            continue
        if os.path.isfile(os.path.join(candidate_app, "models", "telemetry.py")):
            if candidate_app not in __path__:  # type: ignore[name-defined]
                __path__.append(candidate_app)  # type: ignore[name-defined]
            return


_extend_path_with_agent_models()

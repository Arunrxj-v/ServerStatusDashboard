# Test Results

Executed on 2026-12-07 (post-remediation) on the development machine
(macOS, Python 3.12 via uv, Node 26, JDK 17, Android SDK 37). Every number is
from an actual run.

## Summary

| Suite | Command | Result |
|---|---|---|
| Agent (Python) | `cd backend/agent && uv run pytest` | **174 passed** |
| Gateway (Python) | `cd backend/gateway && uv run pytest` | **116 passed** (incl. 5 full-stack integration + 1 packaging) |
| Mobile (Jest) | `cd mobile && npm test -- --ci` | **100 passed**, 9 suites |
| Android (JVM) | `cd mobile/android && ./gradlew test` | **55 passed**, BUILD SUCCESSFUL |
| TypeScript | `cd mobile && npx tsc --noEmit` | **clean** |
| Linting | `uv run ruff check .` (agent + gateway) | **All checks passed** |
| Wheel install + migration | `bash backend/gateway/scripts/verify_wheel_install.sh` | **WHEEL INSTALL VERIFICATION OK** (non-editable, schema at revision 0001) |
| Installer pip-from-source path | `pip install backend/agent backend/gateway` in a fresh venv, `homelab-gateway migrate` | **PIP-FROM-SOURCE MIGRATION OK** |

**Total: 445 automated tests, 0 failures.**

## What the integration suite proves (`backend/gateway/tests/test_agent_integration.py`)

Real FastAPI app (lifespan, migrations, SQLite, auth, rate limits) + real admin
CLI credentials + the real `homelab-agent` console script + real HTTP:

1. Agent exchanges its client credential and streams telemetry; node becomes
   `online`; sequence advances.
2. With a 2 s access-token TTL, the agent refreshes repeatedly, the rotated
   refresh token changes in the 0600 token-state file, and telemetry continues.
3. Start the agent with the gateway down → it retries and recovers when the
   gateway starts (no crash, no mock).
4. A wrong client secret fails safely (process alive, no telemetry); rewriting
   the credentials file with the valid secret recovers without a restart.
5. Refresh rotation + reuse detection + credential-wide token revocation +
   CLI revocation + access-token expiry, all against the real gateway.

## Packaging verification

- `tests/test_packaging.py` builds the wheel and asserts
  `app/alembic/env.py`, `script.py.mako`, `versions/0001_initial.py` are present.
- `scripts/verify_wheel_install.sh` builds both wheels, installs them
  **non-editably** into a fresh venv, runs `homelab-gateway migrate`, and
  asserts the schema + `alembic_version`.
- The gateway installer's exact `pip install <source dir>` path was exercised
  separately and also migrates successfully.

## Security scans

| Scan | Result |
|---|---|
| `bandit -r app` (agent) | **No issues identified** |
| `bandit -r app` (gateway) | **No issues identified** |
| `pip-audit` (both projects) | **No known vulnerabilities found** |
| `npm audit --omit=dev` | **0 vulnerabilities** |
| Secret scan (deploy/docs/TS/Kotlin) | **clean** |

## Not executed here (documented, not claimed)

- Deployment on the two Ubuntu hosts (agents + gateway + Tailscale) — the
  target machines are not reachable from this workstation; runbooks are
  provided and the installers are dry-run/syntax checked.
- On-device Android acceptance (launcher widget installation/resize, FGS
  lifecycle under Android 15/16, reboot, battery saver) — no acceptance run in
  this phase; checklist in `docs/deployment/android-build.md`.
- Real lm-sensors/AMD GPU/NVIDIA paths (macOS has none) — fixture-tested; first
  real check is `homelab-agent --once` on each server, which the new agent
  supports without credentials or network.
- Docker image build — no Docker daemon on this workstation. The same
  non-editable wheel install/migration path the image uses was verified in a
  fresh venv; the Dockerfile copies the packaged `app/alembic`.

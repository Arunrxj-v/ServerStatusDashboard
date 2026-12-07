# Implementation Status

Current state after the backend remediation (2026-12-07). Numbers are from
executed suites, not estimates. See `docs/testing/test-results.md` for the
commands and `docs/final-report.md` for the full report.

| Area | State | Evidence |
|---|---|---|
| Linux agent (collectors, scheduler, transport, systemd, health) | Implemented | `backend/agent`, **174 tests** |
| Agent authentication (credential exchange, refresh rotation, atomic token persistence, rejected-credential recovery) | Implemented | `app/auth.py`, `app/credentials.py`; integration tests against the real gateway |
| FastAPI gateway (auth, ingest, status, history, alerts, WS, Docker views, CLI) | Implemented | `backend/gateway`, **116 tests** |
| Migration packaging (editable + wheel + Docker) | Fixed & verified | `app/alembic`; `tests/test_packaging.py`; `scripts/verify_wheel_install.sh` |
| React Native app (8 screens, design system, Keychain, polling) | Implemented | `mobile/src`, **100 Jest tests**, `tsc` clean |
| Native Android (Glance widget, dataSync FGS, WorkManager, bridge) | Implemented, compiles | `mobile/android`, **55 JVM tests**, `assembleDebug` successful |
| Deployment automation / CI / docs | Implemented | `deploy/`, `.github/workflows/ci.yml`, `docs/deployment/` |
| Two-machine production deployment | **Not executed** | Requires the user's Ubuntu hosts; runbooks provided |
| On-device Android acceptance (launcher widget, Android 15/16 FGS budget, reboot) | **Not executed** | No physical acceptance run; checklist in `docs/deployment/android-build.md` |
| Hardware sensor validation on the real hosts | **Not executed** | First step on each host is `homelab-agent --once` |

## Known platform limits (unchanged)

- Android `dataSync` foreground services have a ~6 h/day budget on Android 15+;
  WorkManager (15-minute minimum) is the fallback; freshness is always shown
  honestly.
- The gateway is single-process (SQLite, in-memory WS/rate state). Restart
  invalidates WS tickets and re-arms alert streaks; scale-out needs
  PostgreSQL/Redis.
- Docker-group membership is root-equivalent; the socket proxy is the
  recommended deployment.

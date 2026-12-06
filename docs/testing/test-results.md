# Test Results

Executed on 2026-12-07 on the development machine (macOS, Python 3.15 via uv,
Node 26, JDK 17, Android SDK 37). Every number below comes from an actual run.

## Summary

| Suite | Command | Result |
|---|---|---|
| Agent (Python) | `cd backend/agent && uv run pytest` | **150 passed** |
| Gateway (Python) | `cd backend/gateway && uv run pytest` | **110 passed** |
| Mobile (Jest) | `cd mobile && npm test -- --ci` | **100 passed**, 9 suites |
| Android (JVM) | `cd mobile/android && ./gradlew test` | **55 passed**, 4 classes |
| Android build | `./gradlew assembleDebug` | **BUILD SUCCESSFUL** → `app-debug.apk` |
| TypeScript | `cd mobile && npx tsc --noEmit` | **clean** |
| Linting | `uv run ruff check .` (agent + gateway) | **All checks passed** |

**Total: 415 automated tests, 0 failures.**

## Security scans

| Scan | Result |
|---|---|
| bandit (agent) | 0 high, 0 medium, 1 low |
| bandit (gateway) | 0 high, 0 medium, 2 low |
| pip-audit (both) | No known vulnerabilities (after the pytest 9 upgrade) |
| npm audit --omit=dev | 0 vulnerabilities |
| Secret scan | clean |

## Smoke tests performed during the build

- Agent `--once` on macOS: contract-valid payload, honest nulls for
  unavailable sensors, `DockerInfo/OllamaInfo` populated via the collectors.
- Agent daemon against a mock gateway: register, 8 telemetry posts (monotonic
  sequence, stable boot_id), 4 heartbeats, healthz, clean SIGTERM shutdown.
- Gateway live serve over HTTP: health 200 leak-free, 401 without token,
  clean shutdown.
- Deploy scripts: `bash -n` on all four, both installers exercised with
  `--dry-run` (no system changes), CI + compose YAML parse.

## Not executed here (documented, not claimed)

- On-device Android tests (widget from launcher, resize, FGS lifecycle under
  Android 15/16, reboot, battery saver) — no physical device attached.
- Deployment on the two Ubuntu hosts (agents + gateway + Tailscale) — the
  target machines are not reachable from this workstation.
- lm-sensors/AMD GPU/NVIDIA paths against real hardware (macOS has none) —
  covered by fixture-based tests; first real validation is
  `homelab-agent --once` on the servers.

Instructions to reproduce those: `docs/deployment/ubuntu-installation.md` and
`docs/deployment/android-build.md`.

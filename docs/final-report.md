# Final Implementation Report

Project: **Homelab Monitor** — Android homelab monitoring app with a native
home-screen widget for two Ubuntu Docker-Swarm machines.
Date: 2026-12-07.

## Features completed

| Area | Delivered |
|---|---|
| Linux agent | asyncio agent: CPU (per-core, freq, load, times), memory/swap, network (Tailscale-aware, rates), storage (capacity, I/O, utilization), processes (top-N, no cmdlines), system, temperatures/fans (psutil→hwmon→thermal), GPU (amdgpu sysfs, nvidia-smi fixed argv); **client-credential token exchange, proactive refresh, atomic 0600 token persistence, rotation recovery** |
| Docker/Swarm | Read-only Engine API collector (GET-only): role/availability/manager status, containers (health, restarts, cached stats), services (desired+running via /tasks); gateway `/api/v1/docker/{nodes,services,containers}` |
| Ollama | Optional localhost discovery (`/api/version`, `/api/tags`, `/api/ps`), never mandatory, never an alert |
| Gateway | FastAPI: opaque rotating tokens + reuse detection, node-bound agent credentials, ws tickets, replay-safe ingest (boot_id+sequence), receipt-time freshness, history (10 s, 30 d), alerts engine, WS fan-out with bounded queues, rate limiting, payload caps, uniform errors, Alembic migrations, admin CLI |
| React Native app | 8 screens (Overview, Machines, Machine Detail, Processes, Docker, Analytics, Alerts, Settings, Diagnostics), glassmorphism design system, TanStack Query polling, Zustand, Keychain, Victory XL charts, strict TS, honest loading/empty/error/stale states |
| Native Android | Two independent Jetpack Glance widgets (Home Server / HP Laptop, each bound to one node, responsive, stale/offline/gateway-unreachable states, manual refresh, machine deep links), `dataSync` foreground service (WS + polling fallback, backoff, timeout→WorkManager), periodic WorkManager + local freshness guard, BootReceiver (worker only), Keystore AES/GCM token storage, typed RN bridge |
| Deployment | hardened systemd units, installers (agent credentials 0600 owned by the service user; gateway Python 3.11 check), Docker compose + Dockerfile with packaged migrations, backup/restore, socket-proxy guide, CI (6 jobs incl. integration + wheel install), 5 operator runbooks |

## Features not completed (with reasons)

- **Multi-ABI / release-signed APK**: debug arm64 APK built; other ABIs and
  signing need CI/keystore. (Signing env-var recipe documented.)
- **On-device verification**: no physical device attached.
- **Live deployment**: the two Ubuntu machines were not reachable from this
  workstation; scripts are dry-run verified.
- **Push notifications for alerts**: in-app alerts + WS frames only.

## Tests executed (all actually run)

| Suite | Result |
|---|---|
| Agent pytest | 174 passed |
| Gateway pytest | 116 passed (incl. 5 full-stack integration + 1 packaging) |
| Mobile jest | 100 passed (9 suites) |
| Android JVM | 55 passed |
| `tsc --noEmit` | clean |
| `ruff check` (both) | clean |
| `gradlew test` | **BUILD SUCCESSFUL** |
| Wheel install + migrations | **WHEEL INSTALL VERIFICATION OK** |
| pip-from-source install + migrations | **PIP-FROM-SOURCE MIGRATION OK** |

**445 automated tests, 0 failures.** Details: `docs/testing/test-results.md`.

## Security findings

Full audit: `docs/security/security-audit.md`. Summary: **bandit clean on both
Python projects**; pip-audit clean; npm audit clean; secret scan clean;
Android manifest exported-component review passed (only launcher-required
components exported, `allowBackup=false`, release cleartext disabled);
installer secrets are 0600/service-owned and never passed via argv.

## Fixed vulnerabilities

pytest advisory PYSEC-2026-1845 (dev-only) → pytest 9.0.3; agent auth lifecycle
(R6); installer credential ownership (R7); gateway migration packaging (R8);
contradictory legacy docs (R9). See `docs/security/remediation-report.md`.

## Remaining risks

1. docker-group alternative grants root-equivalent access (proxy recommended).
2. Single-process gateway limits scale-out; restart re-arms alert streaks.
3. Android 15+ `dataSync` budget and OEM battery management reduce widget
   freshness (mitigated by WorkManager fallback + honest staleness display).
4. Debug APK allows cleartext for Metro only; release builds do not.
5. Physical-device and real-hardware behavior remains to be validated.

## Build artifacts

- Android APK: `mobile/android/app/build/outputs/apk/debug/app-debug.apk`
  (arm64-v8a debug).
- Python packages: `backend/agent` and `backend/gateway` (uv projects with
  committed lockfiles).
- Gateway container: `backend/gateway/Dockerfile` (context = repo root).

## Installation

1. Gateway (home server): `sudo deploy/install-gateway.sh` → create
   credentials with `homelab-gateway create-credential ...` → `tailscale serve`.
2. Agents (both machines): `sudo deploy/install-agent.sh --node-id ... --client-id ... --gateway-url ...`
   (secret via hidden prompt or `--client-secret-file`).
3. Android: build/install the APK, enter gateway URL + client credential in
   Settings, add the widget from the launcher.

Full runbooks: `docs/deployment/`.

## Required manual configuration

- Tailscale on all three devices + `tailscale serve` for TLS.
- Credentials: one agent credential per node, one client credential per phone
  (printed once — store in a password manager).
- Agent credentials file (`/etc/homelab/agent/credentials`, JSON, 0600,
  `homelab-agent:homelab-agent`) and token-state file
  (`/var/lib/homelab-agent/tokens.json`, 0600, created by the agent).
- Optional: Docker socket proxy; Ollama probe URL if non-default.
- Phone: battery-optimization exemption for reliable background updates.

## Process notes (honesty)

- Five subagent workstreams were interrupted by a usage limit mid-run; their
  outputs were inspected, completed, and independently verified by the
  orchestrator (build fixes R2–R5 were found and fixed during that phase).
- A follow-up remediation round fixed the agent authentication design (R6),
  installer credential ownership (R7), and gateway migration packaging (R8),
  adding real full-stack integration tests and a non-editable wheel install
  proof. The deployment runbooks were rewritten to match the implementation.
- Some agent-side collector files predated this build with unclear provenance;
  they were audited (read-only GETs only), completed (stats/tasks/restarts) and
  tested rather than trusted.
- No result in this report is claimed without an executed command behind it.

# Implementation Status

Tracks the spec's phases (§20) and definition of done (§21). Phases are
only marked complete after their verification steps.

Legend: ✅ done · 🟡 partially done · ⬜ not started

## Phase 1 — Linux Agent — ✅ (code complete; hardware verification pending on the two Ubuntu nodes)

| Item | State | Notes |
|---|---|---|
| Collectors (cpu, memory, disk, network, temperature, gpu, processes, system, docker, ollama) | ✅ | `backend/agent/app/collectors/` |
| Telemetry schema (Pydantic v2, schema version 1, strict) | ✅ | `app/models/telemetry.py`, incl. `boot_id`, docker/swarm, ollama |
| First-sample honesty (no fabricated rates) | ✅ | enforced + unit-tested |
| Unsupported sensors reported as unavailable, never zero | ✅ | temperature/gpu null policies tested |
| Process limits, no secrets in records | ✅ | `max_processes`, refresh window, no cmdline/env |
| Config: YAML + env overrides + protected credentials | ✅ | token via env or 0600 file; HTTPS enforced |
| Reliability: bounded queue, backoff+jitter, reconnection, graceful shutdown, JSON logging | ✅ | scheduler + transport tests |
| Agent health endpoint | ✅ | `127.0.0.1:9650/health` |
| Systemd: restart policy, watchdog, hardening | ✅ | `deployment/systemd/homelab-agent.service` |
| Clock synchronization checks | ✅ | `health.clock_synchronized` |
| Agent tests (spec §18.1) | ✅ | 101 tests, all passing |
| Overhead targets (§19) | ⬜ | measure on real nodes during deployment |
| Deploy to both Ubuntu machines | ⬜ | `docs/deployment.md`; requires the nodes |

**Exit condition** — "both agents successfully produce valid metrics":
pending deployment on the actual machines; locally, `--once` + full test
suite pass on macOS dev environment and the payload contract is validated.

## Phase 2 — FastAPI Gateway — ⬜

Auth, node registration, telemetry ingestion (sequence/boot_id replay
rejection), online/offline thresholds, SQLite persistence + retention, REST
API, authenticated WebSocket. Contract already fixed in
`docs/api-contract.md`.

## Phase 3 — Flutter Application — ⬜

## Phase 4 — Native Android Widget (Jetpack Glance) — ⬜

## Phase 5 — Foreground Monitoring — ⬜

## Phase 6 — Docker Dashboard & Alerts — ⬜

## Phase 7 — Security & Production Hardening — ⬜

## Definition of done (§21) — agent-relevant items

- [x] Both agents *can* report their actual hardware (dynamic discovery; HP specs never assumed)
- [x] CPU/per-core usage correct (delta-based, first-sample invalidated)
- [x] RAM/swap correct (pressure from available memory)
- [x] Storage/network correct (deltas, per-interface, Tailscale flag)
- [x] Temperature honesty policy
- [x] Process monitoring (htop-style, bounded, privacy-preserving)
- [x] Authentication (signed requests, per-node credentials, fatal on rejection)
- [x] No hardcoded credentials (env/0600 file, redaction)
- [x] Automated tests for the agent layer
- [x] Installation and recovery documentation (agent)
- [ ] Verified on both real Ubuntu machines
- [ ] Gateway recovery / systemd agent recovery verified on the nodes

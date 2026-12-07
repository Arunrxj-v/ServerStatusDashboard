# Test Plan

Strategy: pure logic gets exhaustive unit tests; boundaries (API, parsers,
storage, bridge contracts) get integration tests with fakes; anything requiring
real hardware or a device is listed as a manual acceptance step instead of an
unverifiable claim.

## Backend (gateway)

Unit: domain status/freshness (clock-injected), token buckets, scrypt hashing,
error envelope, migration/metadata structural equality.
Integration (httpx ASGITransport + real SQLite):
- auth: issue / refresh rotation / reuse revocation / expiry / ws tickets
- ingest: register, telemetry accept, duplicate 409, boot_id reset, node
  mismatch 403 + auto-revoke, oversized 413, malformed 422, schema 415
- status: online/delayed/offline/degraded/unknown via injected clock
- history downsampling, minutes clamp
- alerts open/resolve/streak-break/tick rules
- WebSocket: hello, snapshot/status/alert frames, queue overflow 1013
- rate limiting 429 + Retry-After
- Docker routes: auth, aggregation, degraded flag, freshness, empty DB
- health endpoint leak-free; CLI credential round-trip.

## Linux agent

Rate math + priming (never a rate from a zero baseline), memory math, Tailscale
detection, per-core ordering, process top-N/AccessDenied, config precedence
(fail-fast), payload assembly (schema/sequence/boot_id/collector isolation),
queue drop-oldest, transport retry/401 token re-read/backoff, `--once` contract
validation, graceful shutdown. Docker collector: read-only allowlist, swarm
manager/worker paths, stats caching, tasks aggregation, unavailable socket.
Ollama: absent vs present mapping.

## Mobile (React Native, JS)

Pure domain: freshness boundaries (15 s/60 s edges), formatters incl. null →
"n/a", process sorting. State: session/settings stores with mocked storage.
API: 401 → refresh → retry flow with a mocked adapter. Screens: Overview
loading/empty/error with mocked hooks; Diagnostics checks. Components: metric
card, freshness chip, node card (null-metric path).

## Android (native)

JVM: freshness buckets, snapshot parse (valid, invalid, out-of-range demoted to
null, unknown status message keeps metrics), rate formatting, status→color
mapping. Compile-level: full `assembleDebug` (Kotlin type checks the widget,
service, worker, bridge, storage). Manual on-device checklist: see
`docs/deployment/android-build.md` (install from launcher, resize, stale/offline
states, FGS lifecycle, reboot, battery saver).

## Cross-component integration (new)

`backend/gateway/tests/test_agent_integration.py` runs the real FastAPI app
(lifespan, migrations, SQLite, auth service, rate limits), creates credentials
with the real admin CLI, launches the real `homelab-agent` console script, and
asserts over real HTTP:

- initial client-credential exchange and telemetry ingestion;
- access-token expiry + refresh rotation (2 s TTL) with token-state persistence;
- recovery when the gateway starts after the agent (real network failure);
- invalid credential → fail-safe → credentials-file rotation recovery;
- refresh reuse detection, credential-wide token revocation, CLI revocation.

`tests/test_packaging.py` + `scripts/verify_wheel_install.sh` prove migrations
work in non-editable installations (fresh venv, schema assertion). No mock
bypasses authentication in these tests.

## End-to-end scenarios (mapped)

Both online, one node offline, gateway down, agent stopped, high CPU/RAM, low
disk, worker unavailable, phone offline, auth expired, stale telemetry, service
stopped. In-repo coverage: gateway tests simulate every status/alert case with
injected clocks; the agent suite covers gateway-outage buffering. True
multi-machine E2E requires the two Ubuntu hosts and a physical phone; the
acceptance checklist covers it.

## Quality gates (must pass to release)

1. ruff clean, pytest green (both Python projects)
2. tsc --noEmit clean, jest green
3. gradlew test + assembleDebug green
4. pip-audit/npm audit no known vulnerabilities; secret scan clean
5. no critical/high security finding open

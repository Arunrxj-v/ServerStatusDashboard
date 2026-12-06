# Remediation Report

Each defect found during the build and review phases, with owner, root cause,
fix, and independent re-verification. Nothing here is claimed fixed without a
re-run.

## Dependency vulnerabilities

### R1 — pytest advisory (PYSEC-2026-1845)

- **Severity**: dev-only (test runner; never installed in production).
- **Evidence**: `pip-audit` in both Python projects: `pytest 8.4.2 → 9.0.3`.
- **Root cause**: dev dependency pinned `pytest>=8,<9`.
- **Fix**: bumped to `pytest>=9.0.3,<10` in `backend/agent` and
  `backend/gateway`, lockfiles regenerated with `uv sync`.
- **Verification**: agent suite `150 passed`; gateway `110 passed`;
  `pip-audit` → "No known vulnerabilities found" in both projects.
- **Status**: FIXED.

## Build defects (found during integration)

### R2 — Compose compiler plugin coordinate

- **Severity**: build-blocking.
- **Evidence**: `Could not find org.jetbrains.kotlin:kotlin-compose-plugin-gradle-plugin:2.2.0`.
- **Root cause**: wrong Maven coordinate for the Kotlin Compose compiler plugin.
- **Fix**: `org.jetbrains.kotlin:compose-compiler-gradle-plugin:2.2.0` in the
  root `build.gradle` classpath.
- **Verification**: gradle configuration resolved; `BUILD SUCCESSFUL`.
- **Status**: FIXED.

### R3 — react-native-worklets not a direct dependency

- **Severity**: build-blocking (Reanimated 4 requires it for autolinking).
- **Evidence**: `[Reanimated] react-native-worklets library not found`.
- **Fix**: `npm install react-native-worklets@0.14.1` (matches the Reanimated
  peer range `0.14.x`).
- **Verification**: reanimated gradle tasks pass.
- **Status**: FIXED.

### R4 — android.jar stub org.json in JVM tests

- **Severity**: test-blocking.
- **Evidence**: `Method optString in org.json.JSONObject not mocked`.
- **Fix**: `testImplementation("org.json:json:20240303")` for a real
  implementation on the unit-test classpath (kept strict; no
  `returnDefaultValues`).
- **Verification**: 55 JVM tests pass, 0 failures.
- **Status**: FIXED.

### R5 — Flaky watchdog test

- **Severity**: test-quality (intermittent failure under full-suite load).
- **Evidence**: `test_watchdog_pings_flow_each_tick` failed once in the full
  suite; passed in isolation.
- **Root cause**: fixed `sleep(0.15)` racing a heavy parallel suite.
- **Fix**: deadline-bounded wait until two ticks occurred.
- **Verification**: full agent suite 3 consecutive runs, all green.
- **Status**: FIXED.

## Code defects caught by the agents' own tests earlier (kept for the record)

- RateSampler baseline bug (rates always 0.0 — fabricated values) → fixed + test.
- CPU temperature published one tick late → fixed + test.
- Migration/metadata constraint-name mismatch → fixed + structural test.

## Open items (accepted, not release-blocking)

- Bandit low-severity, low-confidence findings (no medium/high): see the
  security audit; none map to a real exploitable path in this deployment.
- Multi-ABI native builds exceed the dev machine's build timeout; the debug
  build is pinned to `arm64-v8a` (the phone's ABI). Release builds for other
  ABIs are a CI concern.

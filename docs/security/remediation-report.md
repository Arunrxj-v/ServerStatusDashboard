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
- **Verification** (at that time): agent suite `150 passed`; gateway `110 passed` (current: 174 / 116);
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

---

# Round 2 — Deployment-blocking remediation (2026-12-07)

### R6 — Agent could not authenticate (critical)

- **Evidence:** `app/transport.py` sent the token-file value directly as
  `Authorization: Bearer`; the installer wrote the client **secret** there; the
  gateway only accepts access tokens (15-min TTL); no token exchange or refresh
  existed in the agent.
- **Fix:** `app/auth.py` + `app/credentials.py` implement the full OAuth-style
  lifecycle: client credential → access/refresh tokens, proactive refresh,
  one forced refresh per 401, full exchange fallback on rejected refresh,
  atomic 0600 token-state persistence, credentials-file reload for rotation.
  `security.token_file`/`HOMELAB_AGENT_TOKEN` are deprecated and ignored.
- **Verification:** 174 agent tests; 5 full-stack tests run the real agent
  against the real gateway with a 2 s access-token TTL, proving refresh
  rotation, persistence and continued telemetry; invalid credentials fail
  safely and recover after a credentials-file rotation; reuse/revocation
  proven against the real gateway.

### R7 — Installer wrote an unreadable credential and asked for the wrong thing

- **Evidence:** `/etc/homelab/agent/token` was written `root:root` 0600 (the
  service user could not read it), and the prompt asked for a raw "agent token"
  that was actually the client secret.
- **Fix:** `deploy/install-agent.sh` now accepts `--client-id` and a hidden
  prompt/`--client-secret-file`, writes `/etc/homelab/agent/credentials` as
  `homelab-agent:homelab-agent` 0600 (secret via stdin, never argv), verifies
  readability before starting, reports `auth_state`, preserves existing
  collection settings, and migrates deprecated config keys.
- **Verification:** `bash -n`; `--dry-run`; simulated old-config migration is
  valid YAML; integration tests use the same credential-file model.

### R8 — Gateway migrations missing from installed packages (critical)

- **Evidence:** `GATEWAY_ROOT = Path(__file__).parent.parent.parent` pointed at
  `site-packages` for non-editable installs; `alembic/` was not packaged.
  `install-gateway.sh` and the Docker image therefore failed at `migrate`.
- **Fix:** migrations moved to `app/alembic`, listed as package modules/data in
  `pyproject.toml`, resolved via
  `importlib.resources.files("app.db").parent / "alembic"` (anchored to the
  gateway-only `app.db` package because the shared agent also installs `app`).
- **Verification:** editable suite (116 tests), wheel-content test, and
  `scripts/verify_wheel_install.sh` (fresh venv, non-editable wheel install,
  `homelab-gateway migrate`, schema assertion). The installer's exact
  pip-from-source install path was also exercised successfully.

### R9 — Contradictory legacy documentation

- **Evidence:** top-level `docs/deployment.md`, `docs/troubleshooting.md`,
  `docs/security.md`, `docs/api-contract.md` described an HMAC scheme that was
  never implemented, old `deployment/scripts` paths and static tokens.
- **Fix:** replaced with accurate pointers/summaries; updated architecture,
  agent/gateway READMEs, deployment runbooks, configuration and troubleshooting,
  ADR-018/019, and security docs.
- **Verification:** `grep` for the old token/HMAC instructions is clean except
  for intentional deprecation warnings.

## Round 2 security scans

- `bandit` (agent, gateway): **No issues identified**
- `pip-audit` (both): **No known vulnerabilities found**
- `npm audit --omit=dev`: **0 vulnerabilities**
- Secret scan: **clean**

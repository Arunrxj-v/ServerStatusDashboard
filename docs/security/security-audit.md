# Security Audit

Date: 2026-12-07. Auditor: orchestrating agent (independent review role, own
scans re-run against the final tree). Method: automated scanners + manual code
and manifest review of every module.

## Automated scans (actually executed, this tree)

| Scan | Scope | Result |
|---|---|---|
| `bandit -r app -lll -iii` | backend/agent | 0 high, 0 medium. 1 low severity finding (low confidence) |
| `bandit -r app -lll -iii` | backend/gateway | 0 high, 0 medium. 2 low severity findings (medium confidence) |
| `pip-audit` | agent env | 1 advisory (pytest 8.4.2, dev-only) → **fixed**, now "No known vulnerabilities found" |
| `pip-audit` | gateway env | same pytest advisory → **fixed**, now clean |
| `npm audit --omit=dev` | mobile | **0 vulnerabilities** |
| Secret scan (AWS keys, private keys, GitHub/Slack/OpenAI token patterns) | whole tree, excluding tests/fixtures | **clean** |

Bandit's low findings are non-release-blocking (no high/medium) and listed in
the remediation report for transparency.

## Manual review findings

| ID | Severity | Finding | Evidence | Status |
|---|---|---|---|---|
| S1 | Info | Debug APK allows cleartext (`usesCleartextTraffic=true`) | RN gradle plugin sets it `true` for debug only; release forces `false` | Accepted: needed for Metro; release is safe |
| S2 | Low | Agent token stored in a file (`/etc/homelab/agent/token`) | 0600 enforced, 0640 config, dedicated user | Accepted: documented; file perms + least-privilege user |
| S3 | Low | `docker` group alternative ≈ root | `deploy/docker-socket-proxy.md`, installer warning | Accepted with guidance; proxy is the recommended path |
| S4 | Info | Single-process in-memory WS tickets/rate limits | ADR-004 | Accepted: restart invalidates tickets (fail-closed) |

## Verified controls (by test or inspection)

- **AuthN/AuthZ**: every monitoring route requires a bearer token; agent
  credentials are node-bound; client vs agent kinds separated
  (`test_auth.py`, `test_agents_telemetry.py`, `test_docker_api.py`).
- **Replay/duplicate**: `(node_id, boot_id, sequence)` enforced with 409
  (`test_agents_telemetry.py`).
- **Refresh reuse detection**: reuse revokes the credential's whole token set +
  security event (`test_auth.py`).
- **WS tickets**: single-use, 30 s, authenticated issuance (`test_ws.py`).
- **Payload limits**: 413 for declared and streamed oversized bodies
  (`test_agents_telemetry.py`).
- **Rate limiting**: 429 + Retry-After, per credential and per address
  (`test_ratelimit.py`).
- **Schema validation**: strict (`extra=forbid`) → 422 envelope.
- **Health endpoint**: unauthenticated but leak-free (exact keys asserted).
- **Docker**: collectors issue GET only (`test_docker.py::test_read_only_endpoints_only`).
- **TLS**: verification on by default; no code path disables it.
- **Android**: exported component review (manifest), Keystore AES/GCM token
  storage, no secrets in logs, `allowBackup=false`.
- **Logs**: tokens never logged; request logging drops query strings.

## Release gate assessment

| Gate | Status |
|---|---|
| No hardcoded credentials | PASS (secret scan) |
| No unauthenticated monitoring endpoint | PASS |
| TLS verification enabled | PASS |
| Agent identity validated | PASS |
| Unauthorized registration rejected | PASS |
| Replay rejected | PASS |
| Malformed telemetry rejected | PASS |
| Payload limits | PASS |
| Docker restricted | PASS (read-only; proxy recommended) |
| Least-privilege Linux user | PASS (systemd hardening) |
| Tokens securely stored | PASS (Keystore / hashed server-side) |
| Dependency audits run | PASS |
| Critical/high vulnerabilities | NONE OPEN |

## Limitation of this audit

This review cannot prove the absence of vulnerabilities. On-device Android
testing (Keystore under real hardware, launcher widget behavior) and a
penetration test against a live deployment remain recommended before exposing
anything beyond the tailnet.

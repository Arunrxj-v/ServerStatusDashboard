# Security Audit

Date: 2026-12-07 (post-remediation re-audit). Auditor: orchestrating agent
(independent review role; every scan below was re-run against the current
tree). Method: automated scanners + manual code/manifest review.

## Automated scans (executed on this tree)

| Scan | Scope | Result |
|---|---|---|
| `bandit -r app -f txt` | backend/agent | **No issues identified** |
| `bandit -r app -f txt` | backend/gateway | **No issues identified** after fixing two `token_type="bearer"` false positives (constant + `#`-documented) |
| `pip-audit` | agent env | **No known vulnerabilities found** |
| `pip-audit` | gateway env | **No known vulnerabilities found** |
| `npm audit --omit=dev` | mobile | **0 vulnerabilities** |
| Secret scan (AWS keys, private keys, GitHub/Slack/OpenAI patterns) | deploy/docs/TS/Kotlin | **clean** |

## Manual review findings

| ID | Severity | Finding | Evidence | Status |
|---|---|---|---|---|
| S1 | Info | Debug APK allows cleartext (`usesCleartextTraffic=true`) | RN Gradle plugin sets it `true` for debug only; release forces `false` | Accepted: debug/Metro only; use the HTTPS tailnet URL |
| S2 | Low | Agent credentials persisted on disk | `/etc/homelab/agent/credentials` (0600, `homelab-agent`) + `/var/lib/homelab-agent/tokens.json` (0600, atomic replace) | Accepted: restrictive perms + dedicated user; rotation supported |
| S3 | Low | `docker` group alternative ≈ root | `deploy/docker-socket-proxy.md`, installer warning | Accepted with guidance; proxy is the recommended path |
| S4 | Info | Single-process in-memory WS tickets/rate limits | ADR-004 | Accepted: restart invalidates tickets (fail-closed) |
| S5 | Info | Release build signs with the debug keystore (RN template) | `app/build.gradle` | Known; signing guidance provided; debug APK is not for daily use |

## Verified controls (by test or inspection)

- **AuthN/AuthZ**: every monitoring route requires a bearer token; agent
  credentials are node-bound; client vs agent kinds separated
  (`test_auth.py`, `test_agents_telemetry.py`, `test_docker_api.py`).
- **Agent authentication**: the agent exchanges its client credential for
  access/refresh tokens; it never sends the client secret as a bearer. Refresh
  rotation, proactive refresh, atomic 0600 persistence, rejected-credential
  recovery and credentials-file rotation are proven against the **real**
  gateway (`test_agent_integration.py`).
- **Replay/duplicate**: `(node_id, boot_id, sequence)` enforced with 409.
- **Refresh reuse detection**: reuse revokes the credential's whole token set +
  security event; the credential itself can re-exchange.
- **WS tickets**: single-use, 30 s, authenticated issuance.
- **Payload limits**: 413 for declared and streamed oversized bodies.
- **Rate limiting**: 429 + Retry-After, per credential and per address.
- **Schema validation**: strict (`extra=forbid`) → 422 envelope.
- **Health endpoint**: unauthenticated but leak-free (exact keys asserted).
- **Docker**: collectors issue GET only; gateway never touches the socket.
- **TLS**: verification on by default; no code path disables it silently.
- **Android**: exported component review, Keystore AES/GCM token storage, no
  secrets in logs or widget data, `allowBackup=false`.
- **Installer**: credentials are written 0600 owned by the service user (not
  root), read via stdin (never argv), and readability is verified before start.
- **Logs**: credentials/tokens never logged; request logging drops query
  strings (WS tickets).
- **Packaging**: migration scripts ship in the wheel; non-editable install +
  migrations verified in a fresh venv.

## Release gate assessment

| Gate | Status |
|---|---|
| No hardcoded credentials | PASS (secret scan; debug keystore is standard, debug-only) |
| No unauthenticated monitoring endpoint | PASS |
| TLS verification enabled | PASS |
| Agent identity validated | PASS |
| Unauthorized registration rejected | PASS |
| Replay rejected | PASS |
| Malformed telemetry rejected | PASS |
| Payload limits | PASS |
| Docker restricted | PASS (read-only GETs; proxy recommended) |
| Least-privilege Linux user | PASS (systemd hardening) |
| Tokens securely stored | PASS (Keystore / 0600 state / hashed server-side) |
| Dependency audits run | PASS |
| Critical/high vulnerabilities | NONE OPEN |

## Limitation of this audit

This review cannot prove the absence of vulnerabilities. On-device Android
testing (Keystore under real hardware, launcher widget behavior) and a
penetration test against a live deployment remain recommended before exposing
anything beyond the tailnet.

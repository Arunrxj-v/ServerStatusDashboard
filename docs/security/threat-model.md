# Threat Model

Scope: the Homelab Monitor system (two Linux agents, FastAPI gateway, Android
app + widget), deployed privately over Tailscale. STRIDE-style, assets first.

## Assets

1. **Machine telemetry** (process names/users, hostnames, interfaces) — private.
2. **Credentials** — agent tokens (per node), client credentials, access/refresh
   tokens, WS tickets.
3. **Gateway database** — snapshots, history, hashed secrets.
4. **Android device** — Keystore-backed secrets, widget snapshots.
5. **The homelab hosts themselves** — the Docker socket is the crown jewel.

## Trust boundaries

- Phone ↔ gateway (Tailscale + TLS via `tailscale serve`).
- Agent ↔ gateway (same network, per-node credential).
- Agent ↔ Docker daemon (unix socket, read-only GETs).
- App JS ↔ native service (bridge; secrets cross once per start).
- Gateway process ↔ SQLite file (same host).

## Threats and mitigations

| # | Threat | Impact | Mitigation (implemented) | Residual |
|---|---|---|---|---|
| T1 | Stolen phone | Credential access | Secrets in Android Keystore AES/GCM; `allowBackup=false`; device-credential-gated storage; short-lived access tokens | Physical access to unlocked device |
| T2 | Spoofed agent / unauthorized node registration | Fake telemetry | Per-node client credential bound to `node_id`; exchanged for short-lived access + rotating refresh tokens; mismatch → 403 + auto-revoke after 5 mismatches/10 min | Stolen 0600 credentials/token-state file |
| T3 | Replay of captured telemetry | Stale data presented as current | `(node_id, boot_id, sequence)` dedupe; receipt-time freshness | In-window replays of a *new* boot_id impossible without the token |
| T4 | WebSocket hijack | Live feed access | Single-use 30 s WS ticket from an authenticated POST; ticket never logged (query strings dropped from logs) | Ticket theft within 30 s |
| T5 | Malicious API payloads | DoS, parser abuse | Strict Pydantic (`extra=forbid`), 256 KiB cap enforced at middleware AND read time, rate limits, uniform error envelope | CPU of validation itself |
| T6 | Docker socket compromise | **Host root** | Agent issues GET-only requests; socket-proxy recipe (deny-all default); docker-group path loudly warned in installer/docs | docker-group alternative ≈ root if used |
| T7 | Secret leakage in logs/git | Credential theft | Credential/token redaction; no bodies/query strings in logs; secret scan clean; `.gitignore` blocks `secrets/`, `*.token`, `.env`; credentials/token state files are 0600 and owned by the service user | Operator pasting secrets |
| T8 | Insecure Android components | Cross-app attacks | Only the launcher-required receiver + MainActivity exported; service/receivers `exported=false`; release build disables cleartext (RN plugin sets `usesCleartextTraffic=false` for release) | Malicious launcher? (system) |
| T9 | MITM on the tailnet | Interception | TLS verification always on (agent `verify_tls: true`, OkHttp defaults); `tailscale serve` certs; never a "disable verification" switch | Compromised tailnet node |
| T10 | Stolen refresh token | Session takeover | Rotation on every use; reuse detection revokes ALL tokens of the credential + security event; the agent/client re-exchanges the credential and recovers | Token theft before rotation |
| T11 | DoS via resource exhaustion | Gateway down | Rate-limiting token buckets, bounded WS queues (32, close 1013), bounded agent queue (drop-oldest), payload caps, retention pruning | Single-process limits (ADR-004) |
| T12 | Data tampering at rest | History lies | Filesystem permissions (0700 data dir, service user), backups integrity-checked | Root on gateway host |

## Out of scope / accepted

- A fully compromised gateway host (root) — the DB and process are lost by
  definition; backups + revocation procedures are the response.
- Multi-tenant abuse: this is a single-owner private deployment.
- Supply-chain compromise of the OS/Android platform itself.

## Re-assessment triggers

Any new exposed endpoint, any change to auth flows, adding a second user, or
exposing the gateway beyond the tailnet requires a new review.

# Security (Phase 1 state + forward requirements)

Security is a core requirement, not a finishing task. This document records
what the agent already enforces and what the later phases must implement
without regression.

## Network

- The gateway must be reachable **only over Tailscale**; it is never
  exposed to the public internet (no open ports, no unrestricted public
  Cloudflare Tunnel).
- Agents and mobile clients use HTTPS with certificate verification. The
  agent refuses plain HTTP except for localhost development, and never
  disables TLS verification unless the operator explicitly sets
  `security.verify_tls: false` (private CA/self-signed scenario).
- Possession of a Tailscale IP grants *connectivity*, not *authorization*:
  Tailscale ACLs must restrict which devices may reach the gateway, and the
  gateway authenticates every request independently.

## Agent authentication (implemented)

- Every machine has its own credential; there is no shared secret.
- Credentials are never committed to the repository, never placed in YAML,
  and never logged. They come from `HOMELAB_AGENT_TOKEN` or a mode-0600
  token file.
- Every request is signed: `HMAC-SHA256(secret, timestamp.nonce.sha256(body))`
  with the timestamp, nonce and signature headers (`docs/api-contract.md`).
  This gives replay protection (time window + single-use nonce) and
  integrity (body digest) on top of TLS.
- Authentication failure (401/403) is **fatal** for the agent process — it
  never hammers the gateway forever with bad credentials.
- `boot_id` (UUID per agent process) plus per-boot sequence numbers prevent
  replaying old payloads against a restarted agent.
- Rotation/revocation: token files are per-node and trivially replaceable;
  the gateway (Phase 2) must support issuing, rotating and revoking them,
  and must log authentication failures.

## Credentials on Android (Phase 4/5 requirements, not yet implemented)

- Tokens live in Android Keystore-backed secure storage.
- Tokens are never placed in widget RemoteViews/Glance preferences.
- Notification content must not leak credentials or sensitive process data.
- Cache clearing on disconnect/logout; expired-token handling.

## Docker

Docker socket access is effectively root access.

- The agent's Docker collector issues only GET requests to the local socket
  (`/version`, `/info`, `/containers/json`, `/nodes`, `/services`) and only
  ever read operations.
- Recommended: run a restricted Docker API proxy (read-only allow-list,
  e.g. docker-socket-proxy) and point the agent/gateway at it, instead of
  granting raw socket access.
- The gateway must never mount `/var/run/docker.sock` without controls.
- Per-container stats (`restart_count`, `cpu_percent`, memory) are
  deliberately left to the gateway's proxy rather than collected by every
  agent.

## Systemd hardening (implemented)

The unit runs as a dedicated, non-login system user with
`NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`,
kernel/control-group protection, empty capability bounding set, and a
restricted `RestrictAddressFamilies` (unix/inet/inet6 only). The watchdog
detects a hung agent; `Restart=on-failure` recovers crashes.

## Monitoring-only default

The first release is read-only. There is — by design — no remote shell
execution, no SSH from Flutter, no process termination, no container
control, and no arbitrary Docker commands. Any future remote-control
feature requires separate authorization, auditing and confirmation steps.

## Data minimization (implemented)

- Process records contain no command lines, no environment variables, and
  no secrets — only pid, name, user, cpu/mem, state, threads, start time.
- The local health endpoint exposes state counters only, bound to
  127.0.0.1, no credentials, no process data.
- `--print-config` redacts secrets.

## Phase 7 checklist (gateway/mobile, not yet implemented)

- [ ] API rate limiting on agent and client endpoints
- [ ] Input validation review (oversized payloads, malformed timestamps,
      unknown node identities, unsupported schema versions)
- [ ] Credential rotation and revocation flows
- [ ] TLS review (cert verification paths for the mobile client)
- [ ] Dependency scanning in CI
- [ ] Backup/restore verification for the SQLite volume
- [ ] Android permission review (only the permissions in spec §11)

# Security Overview

The authoritative security documents are:

- **[Threat model](security/threat-model.md)**
- **[Security audit](security/security-audit.md)**
- **[Remediation report](security/remediation-report.md)**

Key invariants of the implemented system:

- Tailnet-only exposure; gateway bound to loopback and served over HTTPS by
  `tailscale serve`. No public port is opened.
- Every monitoring endpoint requires an opaque, DB-backed access token; agent
  credentials are node-bound; client and agent credential kinds are separated.
- Agents exchange their `client_id`/`client_secret` for access + rotating
  refresh tokens (no static bearer token, no client secret in `Authorization`).
  Tokens persist atomically in a 0600 file owned by the service user; reuse of
  a consumed refresh token revokes all tokens for that credential.
- Client secrets are stored only as scrypt hashes; tokens only as SHA-256
  hashes. Revocation is immediate and final.
- TLS verification is on by default everywhere and is never disabled by code.
- Docker access is read-only, agent-side, GET-only; the gateway never touches a
  Docker socket. The socket-proxy recipe is recommended over `docker` group
  membership (which is root-equivalent).
- Android secrets use the Android Keystore (AES/GCM) / react-native-keychain;
  the widget data contains no credentials; exported components are minimal.
- Logs never include credentials, tokens, request bodies, or WS ticket query
  strings.

# Agent/Gateway API Contract (superseded)

This early document described an HMAC-signed request scheme
(`X-HL-Timestamp`/`X-HL-Nonce`/`X-HL-Signature`) that was **never implemented**
and is not part of the system. Do not build against it.

The authoritative contracts are:

- **[Telemetry contract v1](contracts/telemetry-v1.md)** — payload schema,
  units, freshness, `boot_id`/sequence replay protection.
- **[Gateway API v1](contracts/api-v1.md)** — `POST /api/v1/auth/token`,
  refresh rotation/reuse detection, single-use WS tickets, agent node binding,
  rate limits, error envelope.

Actual agent authentication: the agent sends its `client_id` + `client_secret`
to `POST /api/v1/auth/token`, uses the returned access token as
`Authorization: Bearer …`, refreshes before expiry, and never sends the client
secret as a bearer token. See `docs/deployment/configuration.md`.

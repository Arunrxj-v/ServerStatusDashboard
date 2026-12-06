"""Authentication use cases (ADR-003: opaque DB-backed tokens).

- Client secrets verified via scrypt, stored hashed only.
- Access tokens: 15 min TTL. Refresh tokens: 30 day TTL, ROTATING on every use.
- Refresh reuse detection: presenting an already-consumed refresh token revokes
  ALL tokens of that credential and writes a ``refresh_reuse`` security event.
- WS tickets: single-use, 30 s TTL, in-memory (ADR-007; single process).
"""

from __future__ import annotations

from datetime import datetime, timedelta

from app.core import security
from app.core.config import Settings
from app.core.errors import ApiError
from app.db.models import CredentialRow, TokenRow
from app.db.repositories import Repositories


class TokenPair:
    __slots__ = ("access_token", "refresh_token", "expires_in")

    def __init__(self, access_token: str, refresh_token: str, expires_in: int) -> None:
        self.access_token = access_token
        self.refresh_token = refresh_token
        self.expires_in = expires_in


class TicketRegistry:
    """In-memory single-use WebSocket tickets (SHA-256 keyed; 30 s TTL)."""

    def __init__(self, ttl_s: int) -> None:
        self._ttl_s = ttl_s
        self._tickets: dict[str, tuple[str, datetime]] = {}  # sha256 -> (credential_id, expires_at)

    def issue(self, credential_id: str, now: datetime) -> str:
        ticket = security.generate_token()
        self._tickets[security.hash_token(ticket)] = (credential_id, now.timestamp() + self._ttl_s)
        return ticket

    def consume(self, ticket: str | None, now: datetime) -> str | None:
        """Burn the ticket: valid once, then gone forever."""
        if not ticket:
            return None
        digest = security.hash_token(ticket)
        entry = self._tickets.pop(digest, None)
        if entry is None:
            return None
        credential_id, expires_ts = entry
        if now.timestamp() > expires_ts:
            return None
        return credential_id

    def prune(self, now: datetime) -> None:
        current = now.timestamp()
        for digest in [d for d, (_, exp) in self._tickets.items() if exp < current]:
            del self._tickets[digest]


class AuthService:
    def __init__(self, repos: Repositories, settings: Settings) -> None:
        self._repos = repos
        self._settings = settings

    # ------------------------------------------------------------------ creds
    async def create_credential(
        self,
        *,
        kind: str,
        now: datetime,
        node_id: str | None = None,
        name: str | None = None,
    ) -> tuple[CredentialRow, str]:
        """Create a credential; returns (row, raw_secret). The secret is never stored."""
        if kind not in ("agent", "client"):
            raise ValueError(f"invalid credential kind: {kind!r}")
        secret = security.generate_secret()
        salt_hex = security.generate_salt_hex()
        row = CredentialRow(
            id=security.generate_token(),  # any unique id; not a secret
            client_id=self._new_client_id(kind),
            kind=kind,
            node_id=node_id,
            name=name,
            secret_salt=salt_hex,
            secret_hash=security.hash_secret(secret, salt_hex).hex(),
            created_at=now,
        )
        row = await self._repos.credentials.create(row)
        await self._repos.security_events.add(
            "credential_created", {"client_id": row.client_id, "kind": kind, "node_id": node_id}, now
        )
        await self._repos.session.commit()
        return row, secret

    def _new_client_id(self, kind: str) -> str:
        return f"{kind}-{security.generate_token()[:12]}"

    async def revoke_credential(self, credential_id: str, now: datetime) -> CredentialRow | None:
        """Revoke a credential and destroy all of its tokens; returns the row or None."""
        row = await self._repos.credentials.get(credential_id)
        if row is None:
            return None
        await self._repos.credentials.set_revoked(credential_id, now)
        await self._repos.tokens.revoke_all_for_credential(credential_id)
        await self._repos.security_events.add(
            "credential_revoked", {"client_id": row.client_id}, now
        )
        await self._repos.session.commit()
        return row

    # ------------------------------------------------------------------ tokens
    async def issue_tokens_for_secret(
        self, client_id: str, client_secret: str, now: datetime
    ) -> TokenPair:
        """POST /auth/token use case: verify secret, issue pair, commit."""
        credential = await self.verify_secret(client_id, client_secret, now)
        pair = await self.issue_token_pair(credential, now)
        await self._repos.session.commit()
        return pair

    async def verify_secret(self, client_id: str, client_secret: str, now: datetime) -> CredentialRow:
        """Scrypt verification; uniform 401 INVALID_CREDENTIALS on any failure."""
        row = await self._repos.credentials.get_by_client_id(client_id)
        if row is None:
            security.verify_decoy_secret(client_secret)  # equalize timing
            raise ApiError(401, "INVALID_CREDENTIALS", "Unknown client_id or wrong client_secret")
        expected = bytes.fromhex(row.secret_hash)
        if not security.verify_secret(client_secret, row.secret_salt, expected):
            raise ApiError(401, "INVALID_CREDENTIALS", "Unknown client_id or wrong client_secret")
        if row.revoked_at is not None:
            raise ApiError(401, "INVALID_CREDENTIALS", "Credential has been revoked")
        return row

    async def issue_token_pair(self, credential: CredentialRow, now: datetime) -> TokenPair:
        access = security.generate_token()
        refresh = security.generate_token()
        await self._repos.tokens.create(
            _token_row(credential.id, "access", access, now, self._settings.access_token_ttl_s)
        )
        await self._repos.tokens.create(
            _token_row(credential.id, "refresh", refresh, now, self._settings.refresh_token_ttl_s)
        )
        return TokenPair(access, refresh, self._settings.access_token_ttl_s)

    async def authenticate_access(self, token: str, now: datetime) -> CredentialRow:
        """Bearer verification for request dependencies. 401 on any failure."""
        if not token:
            raise ApiError(
                401, "UNAUTHORIZED", "Missing bearer token", headers={"WWW-Authenticate": "Bearer"}
            )
        row = await self._repos.tokens.get_by_hash(security.hash_token(token), "access")
        if row is None or row.expires_at <= now:
            raise ApiError(
                401, "UNAUTHORIZED", "Invalid or expired access token", headers={"WWW-Authenticate": "Bearer"}
            )
        credential = await self._repos.credentials.get(row.credential_id)
        if credential is None or credential.revoked_at is not None:
            raise ApiError(
                401, "UNAUTHORIZED", "Credential is no longer valid", headers={"WWW-Authenticate": "Bearer"}
            )
        return credential

    async def rotate_refresh(self, refresh_token: str, now: datetime) -> TokenPair:
        """Consume a refresh token and issue a fresh pair.

        Reuse of an already-consumed refresh token revokes ALL tokens of the
        credential (reuse detection) and logs ``refresh_reuse``.
        """
        if not refresh_token:
            raise ApiError(401, "INVALID_REFRESH", "Missing refresh token")
        row = await self._repos.tokens.get_by_hash(security.hash_token(refresh_token), "refresh")
        if row is None:
            raise ApiError(401, "INVALID_REFRESH", "Unknown refresh token")
        credential = await self._repos.credentials.get(row.credential_id)
        if credential is None or credential.revoked_at is not None:
            raise ApiError(401, "INVALID_REFRESH", "Credential is no longer valid")
        if row.used_at is not None:
            # REUSE DETECTED: scorched-earth revocation of the whole credential's tokens.
            await self._repos.tokens.revoke_all_for_credential(credential.id)
            await self._repos.security_events.add(
                "refresh_reuse",
                {
                    "client_id": credential.client_id,
                    "used_at": row.used_at.isoformat(),
                    "action": "revoked all tokens of credential",
                },
                now,
            )
            await self._repos.session.commit()  # the security event must survive the 401
            raise ApiError(
                401,
                "INVALID_REFRESH",
                "Refresh token reuse detected; all tokens of this credential have been revoked",
            )
        if row.expires_at <= now:
            raise ApiError(401, "INVALID_REFRESH", "Refresh token expired")
        await self._repos.tokens.mark_used(row.id, now)
        pair = await self.issue_token_pair(credential, now)
        await self._repos.session.commit()
        return pair


def _token_row(
    credential_id: str, kind: str, raw_token: str, now: datetime, ttl_s: int
) -> TokenRow:
    return TokenRow(
        id=security.generate_token(),
        credential_id=credential_id,
        kind=kind,
        token_hash=security.hash_token(raw_token),
        expires_at=now + timedelta(seconds=ttl_s),
    )

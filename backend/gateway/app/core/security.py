"""Secret and token cryptography (ADR-003).

- Client secrets are stored only as scrypt hashes (stdlib ``hashlib.scrypt``,
  SHA-256/16384/8/1) with a per-credential random salt.
- Access/refresh/ws tokens are opaque 256-bit values; only their SHA-256 hash
  is ever persisted.
- All comparisons are constant-time.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets

# scrypt parameters (n=2**14, r=8, p=1 -> 16 MiB per hash; fine at auth cadence)
_SCRYPT_N = 16384
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32
_SALT_BYTES = 16
_MAX_SECRET_BYTES = 1024  # guard against DoS via huge inputs

# A fixed decoy (salt, hash) pair used to equalize timing when an unknown
# client_id is probed, so verification work is identical for hits and misses.
_DECOY_SECRET = b"timing-equalization-decoy"
_DECOY_SALT = bytes.fromhex("00" * _SALT_BYTES)
_DECOY_HASH = hashlib.scrypt(
    _DECOY_SECRET, salt=_DECOY_SALT, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P, dklen=_SCRYPT_DKLEN
)


def generate_secret() -> str:
    """A new client secret (shown to the operator exactly once)."""
    return secrets.token_urlsafe(32)


def generate_token() -> str:
    """A new opaque 256-bit token (access, refresh or ws ticket)."""
    return secrets.token_urlsafe(32)


def generate_salt_hex() -> str:
    return secrets.token_bytes(_SALT_BYTES).hex()


def hash_secret(secret: str, salt_hex: str) -> bytes:
    """scrypt(SHA-256, n=16384, r=8, p=1) over ``secret`` with ``salt_hex``."""
    material = secret.encode("utf-8")
    if len(material) > _MAX_SECRET_BYTES:  # pragma: no cover - routes reject earlier
        raise ValueError("secret too long")
    return hashlib.scrypt(
        material,
        salt=bytes.fromhex(salt_hex),
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )


def verify_secret(secret: str, salt_hex: str, expected_hash: bytes) -> bool:
    """Constant-time scrypt verification of a client secret."""
    computed = hash_secret(secret, salt_hex)
    return hmac.compare_digest(computed, expected_hash)


def verify_decoy_secret(secret: str) -> None:
    """Burn the same scrypt work as a real verification for unknown client_ids."""
    hash_secret(secret, _DECOY_SALT.hex())


def hash_token(token: str) -> str:
    """SHA-256 hex digest of an opaque token — the only persisted form."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def token_hashes_equal(a: str, b: str) -> bool:
    """Constant-time comparison of two token hashes."""
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))

"""Transport package: gateway HTTP client and retry primitives."""

from app.transport.client import (
    AuthenticationError,
    GatewayClient,
    GatewayError,
    GatewayUnavailable,
    json_bytes,
)
from app.transport.retry import BoundedPayloadQueue, RetryPolicy

__all__ = [
    "AuthenticationError",
    "BoundedPayloadQueue",
    "GatewayClient",
    "GatewayError",
    "GatewayUnavailable",
    "RetryPolicy",
    "json_bytes",
]

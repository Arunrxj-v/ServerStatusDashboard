"""Telemetry ingest route (agent credentials only).

The body is read and validated manually (not via a FastAPI body model) so the
pipeline can enforce, in contract order:
1. size limit (413 PAYLOAD_TOO_LARGE, also enforced as middleware),
2. JSON syntax (422 VALIDATION_ERROR),
3. schema_version (415 UNSUPPORTED_SCHEMA),
4. strict contract validation via the canonical ``TelemetryPayload`` (422).
"""

from __future__ import annotations

import json
from collections.abc import Callable
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from pydantic import ValidationError

from app.api.deps import (
    get_alert_engine,
    get_broker,
    get_clock,
    get_repositories,
    get_settings,
    rate_limit_credential,
    require_agent,
)
from app.core.config import Settings
from app.core.errors import ApiError, _normalize_validation
from app.db.models import CredentialRow
from app.db.repositories import Repositories
from app.models import TelemetryPayload  # canonical contract model (agent package)
from app.services.alert_engine import AlertEngine
from app.services.telemetry_service import TelemetryService
from app.services.ws_broker import WSBroker

router = APIRouter(prefix="/api/v1")

_rl_telemetry = rate_limit_credential("telemetry_rate_per_min", require_agent)


def _telemetry_service(
    repos: Annotated[Repositories, Depends(get_repositories)],
    settings: Annotated[Settings, Depends(get_settings)],
    alert_engine: Annotated[AlertEngine, Depends(get_alert_engine)],
    broker: Annotated[WSBroker, Depends(get_broker)],
) -> TelemetryService:
    return TelemetryService(repos, settings, alert_engine, broker)


async def read_bounded_body(request: Request, max_bytes: int) -> bytes:
    """Read the request body enforcing the size cap (covers chunked bodies)."""
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > max_bytes:
            raise ApiError(
                413,
                "PAYLOAD_TOO_LARGE",
                f"Payload exceeds {max_bytes} bytes",
                {"max_bytes": max_bytes},
            )
        chunks.append(chunk)
    return b"".join(chunks)


@router.post("/telemetry")
async def post_telemetry(
    request: Request,
    credential: Annotated[CredentialRow, Depends(require_agent)],
    service: Annotated[TelemetryService, Depends(_telemetry_service)],
    settings: Annotated[Settings, Depends(get_settings)],
    clock: Annotated[Callable[[], datetime], Depends(get_clock)],
    _rl: Annotated[CredentialRow, Depends(_rl_telemetry)],
) -> dict[str, Any]:
    body = await read_bounded_body(request, settings.payload_max_bytes)
    try:
        obj = json.loads(body)
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise ApiError(422, "VALIDATION_ERROR", "Malformed JSON body", None) from None
    if not isinstance(obj, dict):
        raise ApiError(422, "VALIDATION_ERROR", "Payload must be a JSON object", None)

    from app import TELEMETRY_SCHEMA_VERSION

    declared = obj.get("schema_version")
    if declared is not None and declared != TELEMETRY_SCHEMA_VERSION:
        raise ApiError(
            415,
            "UNSUPPORTED_SCHEMA",
            f"schema_version {declared!r} is not supported",
            {"supported": TELEMETRY_SCHEMA_VERSION},
        )

    try:
        payload = TelemetryPayload.model_validate(obj)
    except ValidationError as exc:
        raise ApiError(
            422,
            "VALIDATION_ERROR",
            "Payload validation failed",
            _normalize_validation(list(exc.errors())),
        ) from None

    return await service.ingest(credential, payload, clock())

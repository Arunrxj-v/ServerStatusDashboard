"""Uniform error envelope (api-v1 contract).

Every error response — domain rejections, auth failures, validation problems,
rate limits — is rendered as::

    {"error": {"code": <UPPER_SNAKE>, "message": <human readable>, "detail": <any|null>}}

FastAPI's ``HTTPException`` and ``RequestValidationError`` are remapped into the
same envelope.
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger("homelab.gateway.errors")

_HTTP_CODE_MAP = {
    400: "BAD_REQUEST",
    401: "UNAUTHORIZED",
    403: "FORBIDDEN",
    404: "NOT_FOUND",
    405: "METHOD_NOT_ALLOWED",
    409: "CONFLICT",
    413: "PAYLOAD_TOO_LARGE",
    415: "UNSUPPORTED_MEDIA_TYPE",
    422: "VALIDATION_ERROR",
    429: "RATE_LIMITED",
    500: "INTERNAL",
    503: "UNAVAILABLE",
}


class ApiError(Exception):
    """Raise anywhere in the stack to render the uniform error envelope."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        detail: Any = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.detail = detail
        self.headers = headers or {}


def error_body(code: str, message: str, detail: Any = None) -> dict[str, Any]:
    return {"error": {"code": code, "message": message, "detail": detail}}


def error_response(
    status_code: int,
    code: str,
    message: str,
    detail: Any = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content=error_body(code, message, detail),
        headers=headers,
    )


def _normalize_validation(errors: list[Any]) -> list[dict[str, Any]]:
    """Flatten pydantic/FastAPI errors into [{"field", "message", "type"}]."""
    normalized: list[dict[str, Any]] = []
    for err in errors:
        if isinstance(err, dict):
            loc = tuple(err.get("loc", ()))
            message = str(err.get("msg", ""))
            err_type = str(err.get("type", ""))
        else:
            loc = tuple(getattr(err, "loc", ()) or ())
            message = str(getattr(err, "msg", ""))
            err_type = str(getattr(err, "type", ""))
        parts = [str(part) for part in loc]
        if parts and parts[0] in ("body", "query", "path"):
            parts = parts[1:]
        normalized.append(
            {
                "field": ".".join(parts) or "body",
                "message": message,
                "type": err_type,
            }
        )
    return normalized


async def api_error_handler(request: Request, exc: ApiError) -> JSONResponse:
    return error_response(exc.status_code, exc.code, exc.message, exc.detail, exc.headers)


async def http_exception_handler(request: Request, exc: StarletteHTTPException) -> JSONResponse:
    code = _HTTP_CODE_MAP.get(exc.status_code, f"HTTP_{exc.status_code}")
    message = exc.detail if isinstance(exc.detail, str) else "Request failed"
    return error_response(exc.status_code, code, message, exc.detail, getattr(exc, "headers", None))


async def request_validation_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    return error_response(
        422,
        "VALIDATION_ERROR",
        "Request validation failed",
        _normalize_validation(list(exc.errors())),
    )


async def pydantic_validation_handler(request: Request, exc: ValidationError) -> JSONResponse:
    return error_response(
        422,
        "VALIDATION_ERROR",
        "Payload validation failed",
        _normalize_validation(list(exc.errors())),
    )


async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.exception("unhandled error on %s %s", request.method, request.url.path)
    return error_response(500, "INTERNAL", "Internal server error")


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(ApiError, api_error_handler)  # type: ignore[arg-type]
    app.add_exception_handler(StarletteHTTPException, http_exception_handler)
    app.add_exception_handler(RequestValidationError, request_validation_handler)
    app.add_exception_handler(ValidationError, pydantic_validation_handler)  # type: ignore[arg-type]
    app.add_exception_handler(Exception, unhandled_exception_handler)

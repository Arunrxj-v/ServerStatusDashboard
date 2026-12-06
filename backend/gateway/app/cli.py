"""Admin CLI (runs on the gateway host; the only administration surface).

    homelab-gateway create-credential --kind agent --node-id home-server
    homelab-gateway create-credential --kind client --name pixel-tablet
    homelab-gateway list-credentials
    homelab-gateway revoke-credential --client-id <id>
    homelab-gateway migrate
    homelab-gateway serve

Secrets are printed exactly once and stored only as scrypt hashes.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from collections.abc import Sequence
from pathlib import Path


def _ensure_gateway_app_wins() -> None:
    """Make ``import app.main`` resolve to THIS project's module.

    The gateway and the shared-contract agent wheel (ADR-002) both use the
    top-level package name ``app`` and both ship ``app/main.py``. In a
    console-script process the agent's wheel can win the ``app`` name, which
    shadows our ``main.py``. Prepending this package's directory to the
    winning ``app.__path__`` restores correct resolution for every gateway
    submodule while leaving ``app.models`` (unique to the agent) resolvable.
    In contexts where the gateway's ``app`` already won (tests, repo-cwd runs)
    this is a no-op.
    """
    app_module = sys.modules.get("app")
    gateway_app_dir = str(Path(__file__).resolve().parent)
    if app_module is not None and gateway_app_dir not in app_module.__path__:
        app_module.__path__.insert(0, gateway_app_dir)


_ensure_gateway_app_wins()

from app.core.clock import iso_z, utcnow  # noqa: E402
from app.core.config import Settings  # noqa: E402


class CliError(Exception):
    """Operator-facing error; rendered to stderr with exit code 1."""


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="homelab-gateway", description="Homelab Monitor gateway administration"
    )
    sub = parser.add_subparsers(dest="command", required=True)

    create = sub.add_parser("create-credential", help="create a credential (secret printed once)")
    create.add_argument("--kind", required=True, choices=["agent", "client"])
    create.add_argument("--node-id", default=None, help="node binding (agent credentials only)")
    create.add_argument("--name", default=None, help="human-readable label")

    sub.add_parser("list-credentials", help="list all credentials")

    revoke = sub.add_parser("revoke-credential", help="revoke a credential and destroy its tokens")
    revoke.add_argument("--client-id", required=True)

    sub.add_parser("migrate", help="apply all pending Alembic migrations")

    serve = sub.add_parser("serve", help="run the gateway (uvicorn)")
    serve.add_argument("--host", default=None, help="override bind host")
    serve.add_argument("--port", type=int, default=None, help="override bind port")

    return parser


def _open_service(db_path: str):  # -> (engine, session, repos, AuthService)
    from app.db.repositories import Repositories
    from app.db.session import make_engine, make_session_factory
    from app.services.auth_service import AuthService

    engine = make_engine(db_path)
    session_factory = make_session_factory(engine)
    session = session_factory()
    repos = Repositories.for_session(session)
    return engine, session, repos, AuthService(repos, Settings())


async def _run_create(kind: str, node_id: str | None, name: str | None, db_path: str) -> int:
    from app.db.migrations import run_migrations

    run_migrations(db_path)  # idempotent; makes the CLI safe on fresh hosts
    engine, session, repos, service = _open_service(db_path)
    try:
        _row, secret = await service.create_credential(kind=kind, now=utcnow(), node_id=node_id, name=name)
        await session.commit()
    finally:
        await session.close()
        await engine.dispose()
    print("credential created — store the secret now, it is shown ONCE and never again:")
    print(f"  client_id:     {_row.client_id}")
    print(f"  client_secret: {secret}")
    print(f"  kind:          {kind}")
    if node_id:
        print(f"  node_id:       {node_id}")
    if name:
        print(f"  name:          {name}")
    return 0


async def _run_list(db_path: str) -> int:
    engine, session, repos, _service = _open_service(db_path)
    try:
        rows = await repos.credentials.list_all()
    finally:
        await session.close()
        await engine.dispose()
    print(f"{'client_id':<24} {'kind':<8} {'node_id':<20} {'name':<16} {'created_at':<25} revoked")
    for row in rows:
        revoked = iso_z(row.revoked_at) if row.revoked_at else "-"
        created = iso_z(row.created_at) if row.created_at else "-"
        print(
            f"{row.client_id:<24} {row.kind:<8} {row.node_id or '-':<20} "
            f"{row.name or '-':<16} {created:<25} {revoked}"
        )
    return 0


async def _run_revoke(client_id: str, db_path: str) -> int:
    engine, session, repos, service = _open_service(db_path)
    try:
        row = await repos.credentials.get_by_client_id(client_id)
        if row is None:
            raise CliError(f"no credential with client_id {client_id!r}")
        if row.revoked_at is not None:
            print(f"credential {client_id} was already revoked at {iso_z(row.revoked_at)}")
            return 0
        await service.revoke_credential(row.id, utcnow())
    finally:
        await session.close()
        await engine.dispose()
    print(f"credential {client_id} revoked; all of its tokens are destroyed")
    return 0


def _cmd_create(args: argparse.Namespace, settings: Settings) -> int:
    if args.kind == "agent" and not args.node_id:
        raise CliError("--node-id is required for agent credentials (the binding is permanent)")
    if args.kind == "client" and args.node_id:
        raise CliError("--node-id is only valid for agent credentials")
    return asyncio.run(_run_create(args.kind, args.node_id, args.name, settings.db_path))


def _cmd_list(args: argparse.Namespace, settings: Settings) -> int:
    return asyncio.run(_run_list(settings.db_path))


def _cmd_revoke(args: argparse.Namespace, settings: Settings) -> int:
    return asyncio.run(_run_revoke(args.client_id, settings.db_path))


def _cmd_migrate(args: argparse.Namespace, settings: Settings) -> int:
    from app.db.migrations import run_migrations

    run_migrations(settings.db_path)
    print(f"database is at head: {settings.db_path}")
    return 0


def _cmd_serve(args: argparse.Namespace, settings: Settings) -> int:
    import uvicorn

    from app.main import create_app

    host = args.host or settings.bind_host
    port = args.port or settings.bind_port
    # We pass the app INSTANCE rather than an import string: both this gateway
    # and the agent package use the top-level name ``app``, and in a console
    # script process ``import app`` can resolve to the agent's wheel. Passing
    # the instance sidesteps module resolution entirely (single process per
    # ADR-004, so uvicorn's factory introspection is not needed).
    #
    # uvicorn's access log would print query strings (WS tickets); our own
    # middleware logs method+path safely, so we disable uvicorn's.
    uvicorn.run(
        create_app(settings),
        host=host,
        port=port,
        access_log=False,
        log_level="info",
    )
    return 0


_HANDLERS = {
    "create-credential": _cmd_create,
    "list-credentials": _cmd_list,
    "revoke-credential": _cmd_revoke,
    "migrate": _cmd_migrate,
    "serve": _cmd_serve,
}


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    settings = Settings()
    handler = _HANDLERS[args.command]
    try:
        return handler(args, settings)
    except CliError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:  # pragma: no cover - operator Ctrl-C
        return 130


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

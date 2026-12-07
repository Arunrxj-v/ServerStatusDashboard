# Dependency Map & Module Ownership

## Implementation waves and ownership (strict — no agent edits files it does not own)

### Architect (me, orchestrator) — owns
`docs/**` (except security/testing/deployment subdirs owned by SG8/9/10 as noted),
`backend/agent/app/models/**`, `.gitignore`, integration commits, final report.

### Wave A — parallel implementation
| Agent | Owned paths (exhaustive) |
|---|---|
| SG2 Linux agent | `backend/agent/app/{__main__,main,config,scheduler,transport,version,auth,credentials,retry}.py`, `backend/agent/app/collectors/{__init__,base,cpu,memory,network,storage,processes,system,temperature,gpu}.py`, `backend/agent/tests/**`, `backend/agent/pyproject.toml` (dev deps only), `backend/agent/README.md`, `backend/agent/config.yaml` (may extend) |
| SG3 Gateway | `backend/gateway/**` except `app/api/routes/docker.py` + `tests/test_docker_api.py` (SG6); includes `app/alembic` migrations and the integration/packaging tests |
| SG4 Mobile UI | `mobile/src/**`, `mobile/__tests__/**`, `mobile/package.json` (deps/scripts only via npm install), `mobile/tsconfig.json`, `mobile/jest.config.js`, `mobile/index.js` wiring |
| SG5 Native Android | `mobile/android/**` |

### Wave B — after Wave A merges
| Agent | Owned paths |
|---|---|
| SG6 Docker/Ollama | `backend/agent/app/collectors/{docker,ollama}.py` + `backend/agent/tests/test_docker_collector.py`, `backend/agent/tests/test_ollama_collector.py`, `backend/gateway/app/api/routes/docker.py` + `backend/gateway/tests/test_docker_api.py`, `deploy/docker-socket-proxy.md` |
| SG10 DevOps | `deploy/**`, `.github/workflows/**`, `docs/deployment/**`, `backend/gateway/Dockerfile`, `deploy/docker-compose.gateway.yml` |

### Wave C — independent reviews (read everything, own their docs; edits via patches to me)
| Agent | Owned paths |
|---|---|
| SG7 Design | `docs/design-system.md`, concrete UI patches |
| SG8 Security | `docs/security/{threat-model,security-audit,remediation-report}.md` + scans |
| SG9 QA | `docs/testing/{test-plan,test-results,known-limitations}.md` + test runs |

## Dependency rules (violations fail review)

```
gateway/domain ──imports──▶ nothing (pure Python)
gateway/services ──▶ domain, db-repositories
gateway/api ──▶ services          (never db directly)
gateway/* ──▶ app.models (contract)  [shared library dep]
agent/collectors ──▶ models only     (no transport imports)
agent/scheduler ──▶ collectors, transport, config
agent/transport ──▶ models, config   (no collector imports)
mobile/src/components ──▶ state, theme  (never axios)
mobile/src/screens ──▶ repositories, components, state
mobile/src/api ──▶ domain types, config only
android/widget ──▶ storage (DataStore) only
android/service ──▶ storage, network, bridge callbacks
android/bridge ──▶ service lifecycle only
```

## Cross-agent interfaces (defined BEFORE implementation — changes require my sign-off)

1. `TelemetryPayload` + friends — `backend/agent/app/models/telemetry.py` (done).
2. REST/WS API — `docs/contracts/api-v1.md` (done).
3. Native bridge + widget DataStore schema + FGS contract — `docs/contracts/android-bridge.md` (done).
4. Optional collector interface (SG6 drops into SG2's registry):
   `async def collect(ctx: CollectorContext) -> DockerInfo | OllamaInfo` — module-level
   `collect`, registered in `app/collectors/__init__.py` by SG6; SG2 builds the
   registry to look up `collectors.docker`/`collectors.ollama` lazily by module name.
5. Gateway router registration: SG3 leaves a single line
   `app.api.routes.docker:router` in the main router include list guarded by try-import
   so SG6's module (Wave B) activates without touching SG3 files again.
```

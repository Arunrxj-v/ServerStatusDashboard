# Homelab Monitor

Private, monitoring-only observability for a two-node Ubuntu homelab
(Ryzen home server + HP laptop, Docker Swarm, Tailscale), with a
glassmorphism Android app and a native home-screen widget as the primary
interface.

**Status: Phase 1 (Linux agent) implemented and tested.** The FastAPI
gateway, Flutter app and Android widget follow per
[`docs/implementation-status.md`](docs/implementation-status.md).

```text
Android (widget + Flutter app)
        |  Tailscale, HTTPS + WebSocket
FastAPI gateway (home server)
        |  Tailscale, HTTPS, agent-initiated pushes
home-server agent  +  hp-laptop agent
```

## Repository layout

```text
backend/
  agent/               Linux monitoring agent (Phase 1 — implemented)
    app/
      collectors/      cpu, memory, disk, network, temperature, gpu,
                       processes, system, docker, ollama
      transport/       signed HTTP client, retry/backoff, bounded queue
      models/          telemetry contract (Pydantic v2, schema v1)
      config.py        YAML + environment overrides
      scheduler.py     collection loop, queueing, heartbeats, watchdog
      main.py          CLI: run / --once / --print-config
    tests/             101 unit tests (mocked system interfaces)
  gateway/             FastAPI gateway (Phase 2 — not started)
mobile/                Flutter app + Glance widget (Phases 3-5 — not started)
deployment/
  systemd/             hardened homelab-agent.service
  configs/             per-node agent configs (home-server, hp-laptop)
  scripts/             install-agent.sh
docs/                  architecture, api-contract, deployment, security,
                       troubleshooting, implementation-status
```

## Design principles (from the spec)

1. The Android widget is the primary product experience.
2. Native Android functionality is never simulated with Flutter-only workarounds.
3. Each Linux machine monitors independently.
4. Missing hardware information is represented honestly: **unavailable is
   `null`, never zero** — and the first sample after startup is never
   reported as a valid rate.
5. Stale information is never presented as live.
6. Security before remote connectivity; the system is read-only.

## Quick start — agent (Ubuntu node)

```bash
sudo apt install -y python3 python3-venv lm-sensors curl
sudo ./deployment/scripts/install-agent.sh home-server   # or hp-laptop
```

Verify without a gateway (offline, one collection cycle):

```bash
sudo -u homelab-agent HOMELAB_AGENT_CONFIG=/etc/homelab/agent/config.yaml \
    /opt/homelab-agent/venv/bin/homelab-agent --once
```

Health, logs, recovery:

```bash
curl -s http://127.0.0.1:9650/health
journalctl -u homelab-agent -f
```

Full runbook: [`docs/deployment.md`](docs/deployment.md).

## Development — agent

```bash
cd backend/agent
python3 -m venv .venv && .venv/bin/pip install -e ".[dev]"
.venv/bin/pytest          # 101 tests
.venv/bin/ruff check app tests
.venv/bin/python -m app.main --once --config config.yaml
```

Dependencies are pinned in `backend/agent/requirements.txt` (lockfile).

## Documentation

| Document | Contents |
|---|---|
| [`docs/architecture.md`](docs/architecture.md) | system design, data flow, failure modes |
| [`docs/api-contract.md`](docs/api-contract.md) | telemetry schema v1, agent endpoints, auth headers |
| [`docs/deployment.md`](docs/deployment.md) | agent install, config reference, verification |
| [`docs/security.md`](docs/security.md) | auth model, TLS, Docker socket caveats |
| [`docs/troubleshooting.md`](docs/troubleshooting.md) | agent triage |
| [`docs/implementation-status.md`](docs/implementation-status.md) | phase tracker |

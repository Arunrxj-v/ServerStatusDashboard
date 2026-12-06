# Deployment (Phase 1 — Linux agents)

The agent runs on **both** Ubuntu machines as a systemd service. The gateway
(Phase 2) runs on the home server; until it exists, agents can be verified
with `--once`.

## 0. Prerequisites (both nodes)

```bash
sudo apt update
sudo apt install -y python3 python3-venv lm-sensors curl
```

Configure sensors (interactive — do not blindly accept every probe):

```bash
sudo sensors-detect
sensors            # verify chips are visible
sensors -j         # the agent parses this format when present
```

If `sensors` reports nothing, the agent still reads
`/sys/class/hwmon` and `/sys/class/thermal` directly, and reports
temperatures as unavailable when nothing is readable — never as zero.

## 1. Create the per-node token

Each machine gets its own credential (issued by the gateway in Phase 2):

```bash
sudo install -d -m 0750 /etc/homelab/agent
sudo sh -c 'openssl rand -hex 32 > /etc/homelab/agent/token'
sudo chmod 0600 /etc/homelab/agent/token
sudo chown root:root /etc/homelab/agent/token   # or the agent user, see below
```

The token must also be registered on the gateway for the matching node id.

## 2. Install the agent

From the repository root, as root (idempotent — never overwrites an
existing config or token):

```bash
# Home server:
sudo ./deployment/scripts/install-agent.sh home-server

# HP laptop:
sudo ./deployment/scripts/install-agent.sh hp-laptop
```

The script:

- installs `python3-venv`, `lm-sensors`, `curl` via apt,
- creates the `homelab-agent` system user (no login shell),
- copies the code to `/opt/homelab-agent` and builds a venv,
- installs `/etc/homelab/agent/config.yaml` from
  `deployment/configs/agent.<node>.yaml`,
- generates `/etc/homelab/agent/token` (mode 0600) if absent,
- installs and enables the hardened systemd unit.

Then set the real gateway URL:

```bash
sudo sed -i 's|https://home-server.tailnet.example|https://YOUR-GATEWAY|' \
    /etc/homelab/agent/config.yaml
```

HTTPS is enforced (plain HTTP only allowed for localhost). With Tailscale,
use a certificate from `tailscale serve` or your private CA; see
`docs/security.md`.

## 3. Verify before going live

```bash
# One collection cycle, printed locally, nothing sent:
sudo -u homelab-agent HOMELAB_AGENT_CONFIG=/etc/homelab/agent/config.yaml \
    /opt/homelab-agent/venv/bin/homelab-agent --once
```

Check in the output:

- CPU model/cores are the machine's real hardware,
- `cpu.usage_percent` is null on the first sample and populated from the
  second cycle onward,
- memory totals look right; `used_percent` uses available memory,
- storage entries show real mounts, models and capacities,
- temperatures are real or absent (null), never fabricated zeros,
- `docker.available` reflects the node,
- `health.collection_errors` is 0.

Start and observe:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now homelab-agent
sudo systemctl status homelab-agent
journalctl -u homelab-agent -f
curl -s http://127.0.0.1:9650/health | python3 -m json.tool
```

## 4. Docker collector

The agent reads `/var/run/docker.sock` (GET-only: `/version`, `/info`,
`/containers/json`, and on managers `/nodes` + `/services`).

Membership in the `docker` group is **effectively root** on that machine.
Either accept that risk for this dedicated service account:

```bash
sudo usermod -aG docker homelab-agent && sudo systemctl restart homelab-agent
```

…or point the agent at a restricted socket proxy (recommended; see
`docs/security.md`), or disable the collector:

```bash
# /etc/homelab/agent/config.yaml
collection:
  docker: false
```

## 5. Configuration reference

Precedence: built-in defaults < `/etc/homelab/agent/config.yaml` < env vars.

| Environment variable | Overrides |
|---|---|
| `HOMELAB_AGENT_NODE_ID` | `agent.node_id` |
| `HOMELAB_AGENT_HOSTNAME` | `agent.hostname` |
| `HOMELAB_AGENT_COLLECTION_INTERVAL_SECONDS` | `agent.collection_interval_seconds` |
| `HOMELAB_AGENT_HEARTBEAT_SECONDS` | `agent.heartbeat_seconds` |
| `HOMELAB_AGENT_GATEWAY_URL` | `gateway.url` |
| `HOMELAB_AGENT_GATEWAY_TIMEOUT_SECONDS` | `gateway.timeout_seconds` |
| `HOMELAB_AGENT_COLLECT_CPU` etc. | `collection.*` (one per collector) |
| `HOMELAB_AGENT_MAX_PROCESSES` | `limits.max_processes` |
| `HOMELAB_AGENT_PROCESS_REFRESH_SECONDS` | `limits.process_refresh_seconds` |
| `HOMELAB_AGENT_MAX_PAYLOAD_BYTES` | `limits.max_payload_bytes` |
| `HOMELAB_AGENT_AUTHENTICATION_ENABLED` | `security.authentication_enabled` |
| `HOMELAB_AGENT_VERIFY_TLS` | `security.verify_tls` |
| `HOMELAB_AGENT_TOKEN` | per-node credential (never in YAML) |
| `HOMELAB_AGENT_TOKEN_FILE` | `security.token_file` |
| `HOMELAB_AGENT_QUEUE_MAX_PENDING` | `queue.max_pending` |
| `HOMELAB_AGENT_RETRY_*` | `retry.*` |
| `HOMELAB_AGENT_HEALTH_*` | `health.*` |

`homelab-agent --print-config` shows the resolved configuration with the
token redacted.

## 6. Overhead measurement (spec §19)

`health.collector_timings_ms` reports per-collector cost every cycle, and
the localhost health endpoint aggregates state. On each node verify:

```bash
# agent CPU overhead target: < 2% average
top -p $(pgrep -f homelab-agent)
# agent memory target: < 100 MB
ps -o rss= -p $(pgrep -f homelab-agent) | awk '{print $1/1024 " MB"}'
```

If `sensors -j` dominates the cycle on your hardware, raise
`agent.collection_interval_seconds` or set `collection.temperatures: false`.

## 7. Recovery verification (spec §18.5)

- `sudo systemctl kill homelab-agent` → unit restarts (Restart=on-failure).
- Stop the gateway → agent logs backoff warnings, queue stays bounded,
  `health.dropped_payloads` grows slowly; start the gateway → queued
  payloads flush oldest-first with increasing sequences.
- Reboot the node → agent starts automatically via systemd.
- `homelab-agent --once` must always work offline for triage.

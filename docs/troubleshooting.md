# Troubleshooting — Linux agent

## Quick triage

```bash
systemctl status homelab-agent
journalctl -u homelab-agent -n 100 --no-pager
curl -s http://127.0.0.1:9650/health | python3 -m json.tool
sudo -u homelab-agent HOMELAB_AGENT_CONFIG=/etc/homelab/agent/config.yaml \
    /opt/homelab-agent/venv/bin/homelab-agent --once
```

`--once` works offline and prints one full payload — the fastest way to
see what the machine can actually measure.

Logs are structured JSON, one object per line. Filter with `jq`:

```bash
journalctl -u homelab-agent -o cat | jq -c 'select(.event=="telemetry_retry")'
```

## Symptoms

### Agent exits with "authentication ... no token" (exit code 2)

Expected refusal: credentials are mandatory. Set `HOMELAB_AGENT_TOKEN` or
create `/etc/homelab/agent/token` (mode 0600), then register that token on
the gateway for this node id.

### `event=auth_rejected` / `auth_failed` in the log

The gateway answered 401/403: wrong or revoked token, or the node id is not
authorized on the gateway. Fix the credential; the agent will not retry
indefinitely with bad credentials.

### `gateway unreachable, retrying registration` repeats forever

Connectivity, not credentials. Check Tailscale (`tailscale status`), the
gateway URL scheme (HTTPS enforced), and whether the gateway is running.
Backoff caps at `retry.max_delay_seconds` (60 s default) with jitter.

### Temperatures are all null

1. `sensors -j` not available? Install `lm-sensors`, run `sensors-detect`.
2. Check the raw kernel interfaces: `cat /sys/class/hwmon/hwmon*/temp*_input`.
3. Some laptops expose no readable sensors at all — the agent reports this
   honestly (null), and the UI must show "no sensor", not 0 °C.

### `docker.available: false`

- Socket missing: Docker not installed/running on that node.
- Permission denied: the service user cannot read `/var/run/docker.sock`.
  Either add it to the `docker` group (root-equivalent — see
  `docs/security.md`), point the collector at a restricted proxy, or
  disable the collector.

### `health.dropped_payloads` grows during gateway outages

Normal and bounded: the queue holds `queue.max_pending` payloads (default
300 ≈ 10 minutes at a 2 s interval), then drops the oldest. If this is not
enough, either fix the gateway or increase the bound consciously.

### `health.clock_synchronized: false`

The wall clock stepped (NTP correction, resume from suspend). Payload
timestamps are still honest — they carry the machine's real time — and the
gateway uses its own receipt time for staleness, so no data is lost.

### Agent CPU overhead above the 2% target

Check `health.collector_timings_ms` for the slow collector (usually
`sensors -j` or `process_summary` on very busy systems), then raise
`agent.collection_interval_seconds`, lower
`limits.max_processes`, or disable the expensive collector.

### Widget shows stale data (future phases)

By design when a node stops sending telemetry: the last known metrics are
retained but must be clearly marked stale, never shown as live. Verify the
gateway's online/offline thresholds rather than the agent.

## Unit file changes not taking effect

```bash
sudo systemctl daemon-reload
sudo systemctl restart homelab-agent
```

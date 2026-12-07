# Troubleshooting (index)

The current, complete troubleshooting guide is
**[deployment/troubleshooting.md](deployment/troubleshooting.md)**. It covers
agent auth (`auth_state`), refresh/rotation, gateway installation, Python
versions, widgets, Docker permissions and clock skew.

Quick triage on an agent host:

```bash
systemctl status homelab-agent
curl -s http://127.0.0.1:9650/healthz | python3 -m json.tool
journalctl -u homelab-agent -n 100 --no-pager
/opt/homelab-agent/venv/bin/homelab-agent --once     # collector check, offline
```

`--once` needs no credentials or network and prints the exact payload the
collectors produce. On failure, start with `auth_state` in `/healthz`: `ok`,
`rejected` (rotate the credential file), `unavailable` (gateway/network),
`unknown` (no attempt yet).

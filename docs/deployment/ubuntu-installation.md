# Ubuntu Installation Runbook

Targets: **home-server** (gateway + agent, Swarm manager) and **hp-laptop**
(agent, Swarm worker). Both already on Tailscale.

## 0. Preflight (both machines)

```bash
tailscale status                 # both machines visible
sudo apt-get update
python3 --version                # >= 3.10
```

TLS for the gateway comes from `tailscale serve` (ADR-011), no certificates to
manage. Firewall: only allow the tailnet interface.

```bash
sudo ufw allow in on tailscale0
sudo ufw allow ssh
sudo ufw enable
```

## 1. Gateway (home server)

```bash
git clone <repo> ~/homelab-monitor && cd ~/homelab-monitor
sudo deploy/install-gateway.sh          # add --dry-run to preview first
```

Create credentials (printed ONCE — store secrets in a password manager):

```bash
sudo -u homelab-gateway HOMELAB_GATEWAY_DB_PATH=/var/lib/homelab-gateway/data/gateway.sqlite \
  /opt/homelab-gateway/venv/bin/homelab-gateway create-credential --kind agent --node-id home-server
sudo -u homelab-gateway HOMELAB_GATEWAY_DB_PATH=/var/lib/homelab-gateway/data/gateway.sqlite \
  /opt/homelab-gateway/venv/bin/homelab-gateway create-credential --kind agent --node-id hp-laptop
sudo -u homelab-gateway HOMELAB_GATEWAY_DB_PATH=/var/lib/homelab-gateway/data/gateway.sqlite \
  /opt/homelab-gateway/venv/bin/homelab-gateway create-credential --kind client --name phone
```

Expose over the tailnet with TLS:

```bash
sudo tailscale serve --bg 8666       # https://home-server.<tailnet>.ts.net
```

## 2. Agents (home server AND hp laptop)

```bash
sudo deploy/install-agent.sh --node-id home-server \
  --gateway-url https://home-server.<tailnet>.ts.net
# second machine:
sudo deploy/install-agent.sh --node-id hp-laptop \
  --gateway-url https://home-server.<tailnet>.ts.net
```

Optional read-only Docker visibility (Swarm manager data): prefer the socket
proxy (`deploy/docker-socket-proxy.md`); the quick path is `--docker-group`
(prints the root-equivalence warning).

## 3. Verify

```bash
# on the gateway host
curl -s http://127.0.0.1:8666/api/v1/health
# with a client token:
curl -s -H "Authorization: Bearer <access_token>" https://home-server.<tailnet>.ts.net/api/v1/nodes
# on each agent host
curl -s http://127.0.0.1:9650/healthz
systemctl status homelab-agent
```

Both nodes must show `status: online` within ~10 seconds.

## 4. Uninstall

```bash
sudo systemctl disable --now homelab-agent homelab-gateway
sudo rm /etc/systemd/system/homelab-{agent,gateway}.service
sudo rm -rf /opt/homelab-{agent,gateway} /etc/homelab /var/lib/homelab-{agent,gateway}
sudo userdel homelab-agent; sudo userdel homelab-gateway
sudo tailscale serve reset
```

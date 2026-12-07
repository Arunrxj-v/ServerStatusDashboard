# Ubuntu Installation Runbook

Targets: **home-server** (gateway + agent, Swarm manager) and **hp-laptop**
(agent, Swarm worker). Both already on Tailscale.

## 0. Preflight (both machines)

```bash
tailscale status                 # both machines visible
lsb_release -a
python3 --version                # agents: >= 3.10
sudo apt-get update
```

**Python requirements differ:**

| Component | Minimum | Notes |
|---|---|---|
| Agent | Python 3.10 | Ubuntu 22.04 and 24.04 defaults are fine |
| Gateway | Python 3.11 | Ubuntu 24.04 ships 3.12; Ubuntu 22.04 ships 3.10, so install `python3.11`/`python3.12` (e.g. deadsnakes) or run the gateway on 24.04 |

The gateway installer checks this and fails with a clear message instead of
installing an incompatible environment.

TLS for the gateway comes from `tailscale serve` (ADR-011); no certificates to
manage. Firewall: allow only the tailnet interface.

```bash
sudo ufw allow in on tailscale0
sudo ufw allow ssh
sudo ufw enable
```

## 1. Gateway (home server)

```bash
git clone <repo> /opt/homelab-monitor && cd /opt/homelab-monitor
sudo deploy/install-gateway.sh          # add --dry-run to preview first
# On Ubuntu 22.04 with python3.12 installed:
# sudo HOMELAB_PYTHON=python3.12 deploy/install-gateway.sh
```

The installer creates the `homelab-gateway` system user, a virtualenv at
`/opt/homelab-gateway/venv`, installs both packages **non-editably**, runs the
Alembic migrations (shipped inside the wheel), writes
`/etc/homelab/gateway/env`, installs the hardened systemd unit and verifies
`/api/v1/health`.

Check it:

```bash
systemctl status homelab-gateway
curl -fsS http://127.0.0.1:8666/api/v1/health
```

### Create credentials (printed ONCE — store in a password manager)

```bash
export DB=/var/lib/homelab-gateway/data/gateway.sqlite

sudo -u homelab-gateway env HOMELAB_GATEWAY_DB_PATH=$DB \
  /opt/homelab-gateway/venv/bin/homelab-gateway create-credential \
  --kind agent --node-id home-server

sudo -u homelab-gateway env HOMELAB_GATEWAY_DB_PATH=$DB \
  /opt/homelab-gateway/venv/bin/homelab-gateway create-credential \
  --kind agent --node-id hp-laptop

sudo -u homelab-gateway env HOMELAB_GATEWAY_DB_PATH=$DB \
  /opt/homelab-gateway/venv/bin/homelab-gateway create-credential \
  --kind client --name oppo-reno-13
```

Each agent credential is permanently bound to its `--node-id`; the client
credential is what the Android app uses. `create-credential` prints a
`client_id` and a one-time `client_secret`. The gateway stores only a scrypt
hash of the secret and a SHA-256 hash of issued tokens.

### Expose TLS over the tailnet

```bash
sudo tailscale serve --bg 8666
sudo tailscale serve status        # copy the https://<dns> URL; do NOT append :8666
```

The gateway itself stays bound to `127.0.0.1:8666`; only Tailscale serves it.

## 2. Agents (home server AND hp laptop)

The agent now authenticates like the Android app: it exchanges its client
credential for a short-lived access token + rotating refresh token, persists
the pair atomically in `/var/lib/homelab-agent/tokens.json` (0600), refreshes
before expiry, and re-reads `/etc/homelab/agent/credentials` if the credential
is rejected. It never sends the client secret as a bearer token.

```bash
# home server
sudo deploy/install-agent.sh \
  --node-id home-server \
  --client-id <agent-client-id-for-home-server> \
  --gateway-url https://<dns>
# paste the client_secret at the hidden prompt

# hp laptop
sudo deploy/install-agent.sh \
  --node-id hp-laptop \
  --client-id <agent-client-id-for-hp-laptop> \
  --gateway-url https://<dns>
```

For unattended installs, put the secret in a root-readable file (never in the
command line, which is visible in `ps`):

```bash
sudo deploy/install-agent.sh --node-id hp-laptop \
  --client-id <agent-client-id> --gateway-url https://<dns> \
  --client-secret-file /root/hp-laptop.secret
```

Optional read-only Docker visibility: prefer the socket proxy
(`deploy/docker-socket-proxy.md`); the quick path is `--docker-group` (the
installer prints the root-equivalence warning).

The installer preserves an existing `config.yaml` and its collection options,
and migrates the deprecated `security.token_file` setting to
`security.credentials_file` + `security.token_state_file`.

## 3. Verify

```bash
# gateway host
curl -fsS http://127.0.0.1:8666/api/v1/health
sudo tailscale serve status

# obtain a client access token (avoid pasting secrets into shell history)
read -r -s -p 'client_id: ' CID; echo; export CID
read -r -s -p 'client_secret: ' CSEC; echo; export CSEC
ACCESS=$(python3 -c 'import json,os;print(json.dumps({"client_id":os.environ["CID"],"client_secret":os.environ["CSEC"]}))' \
  | curl -fsS -X POST https://<dns>/api/v1/auth/token -H 'Content-Type: application/json' --data-binary @- \
  | python3 -c 'import json,sys;print(json.load(sys.stdin)["access_token"])')
curl -fsS -H "Authorization: Bearer $ACCESS" https://<dns>/api/v1/nodes

# each agent host
curl -fsS http://127.0.0.1:9650/healthz
systemctl status homelab-agent
journalctl -u homelab-agent -n 50 --no-pager
```

Both nodes must show `status: online` and `freshness: live` within ~10 seconds.
On the agent host, `auth_state` in `/healthz` must be `ok`.

## 4. Credential rotation and revocation

```bash
export DB=/var/lib/homelab-gateway/data/gateway.sqlite
GW="/opt/homelab-gateway/venv/bin/homelab-gateway"

# list
sudo -u homelab-gateway env HOMELAB_GATEWAY_DB_PATH=$DB $GW list-credentials

# revoke (also destroys all of its tokens)
sudo -u homelab-gateway env HOMELAB_GATEWAY_DB_PATH=$DB $GW revoke-credential \
  --client-id <client-id>
```

**Rotate an agent credential:** create a new one, write it atomically as the
service user, and the running agent adopts it on the next rejection without a
restart:

```bash
sudo -u homelab-gateway env HOMELAB_GATEWAY_DB_PATH=$DB $GW create-credential \
  --kind agent --node-id home-server > /root/new-home-server.txt
# extract client_id/client_secret from that file, then on the agent host:
printf '{"client_id":"<new-id>","client_secret":"<new-secret>"}' | \
  sudo tee /etc/homelab/agent/credentials.new >/dev/null
sudo chown homelab-agent:homelab-agent /etc/homelab/agent/credentials.new
sudo chmod 600 /etc/homelab/agent/credentials.new
sudo mv /etc/homelab/agent/credentials.new /etc/homelab/agent/credentials
```

**Rotate the Android client:** revoke, create a new `--kind client`, enter the
new ID/secret in Settings → Save & Test.

Refresh tokens rotate on every use. Presenting an already-consumed refresh
token revokes all tokens of that credential (reuse detection); the credential
itself survives and can exchange again. Revoking a credential is final.

## 5. Uninstall

```bash
sudo systemctl disable --now homelab-agent homelab-gateway
sudo rm /etc/systemd/system/homelab-{agent,gateway}.service
sudo rm -rf /opt/homelab-{agent,gateway} /etc/homelab /var/lib/homelab-{agent,gateway}
sudo userdel homelab-agent; sudo userdel homelab-gateway
sudo tailscale serve reset
```

## Docker alternative (gateway)

The image now ships the migration scripts; a stack file is not provided
(`docker stack deploy` does not support `build`/`container_name`), so use
Compose on the manager:

```bash
docker compose -f deploy/docker-compose.gateway.yml up -d --build
docker compose -f deploy/docker-compose.gateway.yml exec gateway \
  homelab-gateway create-credential --kind agent --node-id home-server
```

The compose file publishes the port on `127.0.0.1` only — never expose 8666
publicly. Keep `tailscale serve` in front.

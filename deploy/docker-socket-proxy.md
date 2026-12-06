# Read-only Docker socket access

The agent's Docker collector needs the Docker Engine API. There are two ways
to grant it, with very different risk profiles.

## Why this matters

Membership in the `docker` group is **equivalent to root**: anyone who can talk
to `/var/run/docker.sock` can start a privileged container and mount the host
filesystem. The agent only ever issues GET requests (`/version`, `/info`,
`/nodes`, `/services`, `/containers/json`, `/containers/{id}/stats?stream=false`),
but the socket itself does not enforce that.

## Recommended: read-only socket proxy

Run [tecnativa/docker-socket-proxy](https://github.com/Tecnativa/docker-socket-proxy)
on the Swarm manager; expose only the read endpoints the agent uses.

```yaml
# docker-compose.socket-proxy.yml (on the manager, e.g. home-server)
services:
  docker-socket-proxy:
    image: tecnativa/docker-socket-proxy:0.3
    container_name: docker-socket-proxy
    restart: unless-stopped
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
    environment:
      INFO: 1        # /info, /version
      NODES: 1       # /nodes (Swarm manager)
      SERVICES: 1    # /services (Swarm manager)
      CONTAINERS: 1  # /containers/json, /containers/{id}/stats
      VERSION: 1
      # everything else stays 0 (default deny): POST, EXEC, IMAGES, VOLUMES...
    ports:
      - "127.0.0.1:2375:2375"
```

Then point the agent at `tcp://127.0.0.1:2375`. The agent's collector supports
the unix socket by default; set the socket path/URL in the agent environment
(see `backend/agent/README.md`) or bind-mount the proxy socket.

The proxy enforces GET-only at the network layer, so a compromised agent cannot
start containers or exec into them.

## Simple alternative: docker group membership

```bash
sudo deploy/install-agent.sh --node-id home-server --gateway-url ... --docker-group
```

This adds `homelab-agent` to the `docker` group. The installer prints the
warning; systemd hardening may also need `SupplementaryGroups=docker` in the
unit (a commented line is provided).

Use this only on a trusted homelab where you accept that the agent user is
effectively root.

## What the gateway and app see

Nothing but the parsed telemetry fields: the gateway never receives socket
access, and the app never talks to Docker (ADR-009).

# Homelab Monitor gateway image.
#
# Build context is the REPOSITORY ROOT (the gateway depends on the agent
# package by path for the shared telemetry contract):
#   docker build -f backend/gateway/Dockerfile -t homelab-gateway .
FROM python:3.12-slim AS builder

WORKDIR /build
RUN pip install --no-cache-dir --upgrade pip

COPY backend/agent /build/backend/agent
COPY backend/gateway /build/backend/gateway

RUN pip install --no-cache-dir --prefix=/install /build/backend/agent \
 && pip install --no-cache-dir --prefix=/install /build/backend/gateway


FROM python:3.12-slim

RUN groupadd --system homelab && useradd --system --gid homelab --no-create-home homelab
COPY --from=builder /install /usr/local

RUN install -d -m 0700 -o homelab -g homelab /var/lib/homelab-gateway/data
USER homelab
WORKDIR /var/lib/homelab-gateway

ENV HOMELAB_GATEWAY_DB_PATH=/var/lib/homelab-gateway/data/gateway.sqlite \
    HOMELAB_GATEWAY_BIND_HOST=0.0.0.0 \
    HOMELAB_GATEWAY_BIND_PORT=8666 \
    HOMELAB_GATEWAY_MIGRATE_ON_STARTUP=true

EXPOSE 8666
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8666/api/v1/health', timeout=4).status == 200 else 1)"

CMD ["homelab-gateway", "serve"]

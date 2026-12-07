FROM node:24-bookworm-slim AS service

WORKDIR /app
ENV CDN_DATA_ROOT=/app/data

RUN install -d -o node -g node data/origin data/controller data/replica-a data/replica-b
COPY --chown=node:node src/service.js ./src/service.js
COPY --chown=node:node public/ ./public/

USER node
ENTRYPOINT ["node", "src/service.js"]

FROM service AS origin
COPY --chown=node:node data/origin/sample.mp4 data/origin/second.mp4 ./data/origin/

FROM node:24-bookworm-slim AS tls-init
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*
COPY scripts/init-tls.sh /usr/local/bin/init-tls.sh
ENTRYPOINT ["sh", "-ec", "sh /usr/local/bin/init-tls.sh /tls && chown node:node /tls /tls/cert.pem /tls/key.pem"]

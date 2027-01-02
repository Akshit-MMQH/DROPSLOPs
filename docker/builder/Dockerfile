# Used for every build container, and for the proxy that gives them internet access.
FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN npm install --global corepack@0.34.0 && npm cache clean --force
COPY proxy.mjs /opt/proxy.mjs
USER node

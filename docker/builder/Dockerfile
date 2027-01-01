# Used for every build and workspace container, and for the proxies that give them internet access.
# After a change, raise the number in BUILDER_IMAGE and in docker-compose.yml, so that every installation builds it again.
FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN npm install --global corepack@0.34.0 && npm cache clean --force
COPY proxy.mjs /opt/proxy.mjs
# A new volume takes over the owner of the folder it is mounted on. Without this, it would belong to root.
RUN install --directory --owner=node --group=node --mode=0700 /workspace
USER node

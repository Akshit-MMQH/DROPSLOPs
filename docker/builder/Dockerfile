# Used for every build and workspace container, and for the proxies that give them internet access.
# After a change here, in apps/workspace-agent or in packages/shared, raise the number in BUILDER_IMAGE
# and in docker-compose.yml, so that every installation builds it again.
FROM node:22-bookworm-slim AS base
RUN npm install --global corepack@0.34.0 && npm cache clean --force

# The packages that the agent in a workspace needs. Its terminals have to be compiled, and the compiler
# stays behind in this stage.
FROM base AS packages
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++
WORKDIR /install
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/workspace-agent/package.json apps/workspace-agent/
COPY packages/shared/package.json packages/shared/
RUN corepack pnpm install --frozen-lockfile --prod --ignore-scripts --filter "@dropslop/workspace-agent..."
# pnpm also installed everything that the project itself uses, so this takes only what the agent imports.
RUN mkdir --parents /packages/@dropslop \
  && cp --recursive --dereference apps/workspace-agent/node_modules/node-pty apps/workspace-agent/node_modules/ws \
    packages/shared/node_modules/zod /packages/ \
  && ln --symbolic ../../packages/shared /packages/@dropslop/shared
RUN cd "$(readlink --canonicalize apps/workspace-agent/node_modules/node-pty)" \
  && node /usr/local/lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js rebuild --nodedir=/usr/local \
  && cd /packages/node-pty \
  && rm -r prebuilds deps src scripts \
  && install -D "$OLDPWD/build/Release/pty.node" build/Release/pty.node

FROM base
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
# A new volume takes over the owner of the folder it is mounted on. Without this, it would belong to root.
RUN install --directory --owner=node --group=node --mode=0700 /workspace
COPY docker/builder/proxy.mjs docker/builder/relay.mjs /opt/
COPY --from=packages /packages /opt/dropslop/node_modules
COPY packages/shared /opt/dropslop/packages/shared
COPY apps/workspace-agent /opt/dropslop/apps/workspace-agent
USER node

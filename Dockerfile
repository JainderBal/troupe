# syntax=docker/dockerfile:1
#
# Troupe's API, MCP endpoint and worker, built for a container host such as Render (#32).
#
#   docker build -t troupe-api .
#   docker run --rm -p 4000:4000 --env-file .env troupe-api
#
# The same image runs the worker with `node dist/worker.js`, or both in one process with
# RUN_WORKER=true, as on free plans that have no worker service. Secrets come from the host's
# environment at run time: nothing secret is copied into an image layer or passed as a build arg.

ARG NODE_VERSION=24

# pnpm, through Corepack, at the version package.json pins.
FROM node:${NODE_VERSION}-slim AS pnpm
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    CI=true
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack install

# Every dependency, to compile the TypeScript.
FROM pnpm AS build
COPY apps/api/package.json apps/api/
COPY packages/client/package.json packages/client/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @troupe/api...
COPY tsconfig.base.json ./
COPY apps/api ./apps/api
RUN pnpm --filter @troupe/api run build

# Only what the API needs at run time.
FROM pnpm AS production-dependencies
COPY apps/api/package.json apps/api/
COPY packages/client/package.json packages/client/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter @troupe/api

FROM node:${NODE_VERSION}-slim AS runtime
ENV NODE_ENV=production \
    PORT=4000
WORKDIR /app
# pnpm links each package's dependencies from the root store: both folders are needed.
COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=production-dependencies --chown=node:node /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=build --chown=node:node /app/apps/api/package.json ./apps/api/package.json
COPY --from=build --chown=node:node /app/apps/api/dist ./apps/api/dist
COPY --from=build --chown=node:node /app/apps/api/drizzle ./apps/api/drizzle
WORKDIR /app/apps/api
USER node
EXPOSE 4000
# Migrations run at start, under an advisory lock, before the server takes traffic (§5).
CMD ["node", "dist/main.js"]

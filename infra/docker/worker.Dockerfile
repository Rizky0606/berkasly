# syntax=docker/dockerfile:1

FROM node:26.15.1-bookworm-slim AS build
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN npm install --global pnpm@12.30.1
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json ./apps/web/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY packages/db/package.json ./packages/db/package.json
RUN pnpm install --frozen-lockfile
COPY apps/worker/tsconfig.json ./apps/worker/tsconfig.json
COPY apps/worker/src ./apps/worker/src
COPY packages/core/tsconfig.json ./packages/core/tsconfig.json
COPY packages/core/src ./packages/core/src
COPY packages/db/tsconfig.json ./packages/db/tsconfig.json
COPY packages/db/prisma.config.ts ./packages/db/prisma.config.ts
COPY packages/db/prisma ./packages/db/prisma
COPY packages/db/src ./packages/db/src
RUN pnpm --filter @berkasly/core build \
    && pnpm --filter @berkasly/db build \
    && pnpm --filter worker build \
    && pnpm deploy --filter worker --prod /app/deploy

FROM node:26.15.1-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ghostscript \
        qpdf \
        poppler-utils \
        libheif-examples \
        fonts-crosextra-carlito \
        fonts-liberation \
        fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 worker \
    && useradd --uid 10001 --gid worker --no-create-home --shell /usr/sbin/nologin worker \
    && mkdir -p /data /work \
    && chown worker:worker /data /work
COPY --from=build --chown=worker:worker /app/deploy ./
# Prisma CLI + schema/migrations ship in the runtime image so deployment and
# restore paths can run `prisma migrate deploy` without a separate tool image.
COPY --from=build --chown=worker:worker /app/packages/db/prisma.config.ts ./packages/db/prisma.config.ts
COPY --from=build --chown=worker:worker /app/packages/db/prisma ./packages/db/prisma
COPY --from=build --chown=worker:worker /app/packages/db/package.json ./packages/db/package.json
# The copied package.json keeps workspace:* deps that npm cannot resolve, and
# prisma.config.ts imports dotenv; install dotenv locally so the CLI can load
# the config module outside pnpm.
# prisma CLI is installed locally (not globally) so `prisma/config` resolves
# from prisma.config.ts; network egress is unavailable at runtime, so this
# must happen at build time.
RUN npm pkg delete devDependencies --prefix packages/db \
    && npm install --prefix packages/db --no-save --loglevel=error prisma@7.10.1 dotenv@18.0.10
COPY infra/scripts/check-arm64.sh ./check-arm64.sh
RUN chmod 0555 ./check-arm64.sh
USER worker
CMD ["node", "dist/apps/worker/src/index.js"]

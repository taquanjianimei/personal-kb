# syntax=docker/dockerfile:1

FROM oven/bun:1-slim AS deps
WORKDIR /app

COPY package.json bun.lock bunfig.toml tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/

RUN bun install --frozen-lockfile

FROM deps AS build
WORKDIR /app

COPY packages/shared ./packages/shared
COPY apps/web ./apps/web

RUN bun run build

FROM oven/bun:1-slim AS prod-deps
WORKDIR /app

COPY package.json bun.lock bunfig.toml tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/

RUN bun install --frozen-lockfile --production && mkdir -p /app/apps/server/node_modules

FROM oven/bun:1-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3860 \
    KB_ROOT=/data

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/package.json /app/bun.lock /app/tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/server ./apps/server
COPY --from=prod-deps /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY apps/web/package.json ./apps/web/package.json

RUN mkdir -p /data/vault/docs /data/vault/assets /data/data/uploads \
    && chown -R bun:bun /data /app

USER bun
VOLUME ["/data"]
EXPOSE 3860

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||'3860')+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["bun", "apps/server/src/index.ts"]

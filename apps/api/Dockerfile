# syntax=docker/dockerfile:1

FROM node:22-alpine AS base
WORKDIR /app
RUN apk add --no-cache openssl ca-certificates

FROM base AS deps-dev
COPY package.json package-lock.json prisma.config.ts ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/agent-profiles/package.json ./packages/agent-profiles/
COPY packages/agents/package.json ./packages/agents/
COPY packages/artifacts/package.json ./packages/artifacts/
COPY packages/billing/package.json ./packages/billing/
COPY packages/browser/package.json ./packages/browser/
COPY packages/coding/package.json ./packages/coding/
COPY packages/conversations/package.json ./packages/conversations/
COPY packages/knowledge/package.json ./packages/knowledge/
COPY packages/mcp/package.json ./packages/mcp/
COPY packages/memory/package.json ./packages/memory/
COPY packages/observability/package.json ./packages/observability/
COPY packages/providers/package.json ./packages/providers/
COPY packages/routing/package.json ./packages/routing/
COPY packages/shared/package.json ./packages/shared/
COPY packages/tools/package.json ./packages/tools/
COPY packages/usage/package.json ./packages/usage/
COPY packages/workflows/package.json ./packages/workflows/
RUN --mount=type=cache,id=nexvision-npm,target=/root/.npm,sharing=locked \
  npm config set fetch-retries 5 \
  && npm config set fetch-retry-mintimeout 20000 \
  && npm config set fetch-retry-maxtimeout 120000 \
  && npm config set maxsockets 4 \
  && npm ci
FROM deps-dev AS builder
COPY tsconfig.base.json ./
COPY prisma ./prisma
COPY packages ./packages
COPY apps/api ./apps/api
RUN DATABASE_URL="postgresql://build:build@127.0.0.1:5432/build" npx prisma generate
RUN npm run build --workspace=@nexvision/shared \
  && npm run build --workspace=@nexvision/observability \
  && npm run build --workspace=@nexvision/providers \
  && npm run build --workspace=@nexvision/routing \
  && npm run build --workspace=@nexvision/conversations \
  && npm run build --workspace=@nexvision/artifacts \
  && npm run build --workspace=@nexvision/billing \
  && npm run build --workspace=@nexvision/usage \
  && npm run build --workspace=@nexvision/knowledge \
  && npm run build --workspace=@nexvision/memory \
  && npm run build --workspace=@nexvision/tools \
  && npm run build --workspace=@nexvision/mcp \
  && npm run build --workspace=@nexvision/agent-profiles \
  && npm run build --workspace=@nexvision/agents \
  && npm run build --workspace=@nexvision/browser \
  && npm run build --workspace=@nexvision/coding \
  && npm run build --workspace=@nexvision/workflows \
  && npm run build --workspace=@nexvision/api

FROM base AS prod-deps
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/agent-profiles/package.json ./packages/agent-profiles/
COPY packages/agents/package.json ./packages/agents/
COPY packages/artifacts/package.json ./packages/artifacts/
COPY packages/billing/package.json ./packages/billing/
COPY packages/browser/package.json ./packages/browser/
COPY packages/coding/package.json ./packages/coding/
COPY packages/conversations/package.json ./packages/conversations/
COPY packages/knowledge/package.json ./packages/knowledge/
COPY packages/mcp/package.json ./packages/mcp/
COPY packages/memory/package.json ./packages/memory/
COPY packages/observability/package.json ./packages/observability/
COPY packages/providers/package.json ./packages/providers/
COPY packages/routing/package.json ./packages/routing/
COPY packages/shared/package.json ./packages/shared/
COPY packages/tools/package.json ./packages/tools/
COPY packages/usage/package.json ./packages/usage/
COPY packages/workflows/package.json ./packages/workflows/
RUN --mount=type=cache,id=nexvision-npm,target=/root/.npm,sharing=locked \
  npm config set fetch-retries 5 \
  && npm config set fetch-retry-mintimeout 20000 \
  && npm config set fetch-retry-maxtimeout 120000 \
  && npm config set maxsockets 4 \
  && npm ci --omit=dev --ignore-scripts

FROM deps-dev AS migrator
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/apps/api/src/generated ./apps/api/src/generated
USER node
CMD ["npx", "prisma", "migrate", "deploy"]

FROM base AS runtime-base
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/package.json ./package.json
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder /app/apps/api/dist ./apps/api/dist
RUN mkdir -p /app/storage && chown -R node:node /app/storage /app/apps /app/packages
USER node

FROM runtime-base AS api
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/api/v1/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "apps/api/dist/server.js"]

FROM runtime-base AS worker
ENV NODE_OPTIONS=--max-old-space-size=1024
CMD ["node", "apps/api/dist/worker.js"]

# syntax=docker/dockerfile:1

FROM node:22-alpine AS builder
WORKDIR /app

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
  && npm ci

COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY packages/artifacts ./packages/artifacts
COPY apps/web ./apps/web

ARG VITE_ARTIFACT_SANDBOX_ORIGIN=""
ENV VITE_ARTIFACT_SANDBOX_ORIGIN=${VITE_ARTIFACT_SANDBOX_ORIGIN}

RUN npm run build --workspace=@nexvision/shared \
  && npm run build --workspace=@nexvision/artifacts \
  && npm run build --workspace=@nexvision/web

FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/nginx-health || exit 1
CMD ["nginx", "-g", "daemon off;"]

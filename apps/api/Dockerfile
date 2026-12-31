FROM node:22-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV COREPACK_ENABLE_STRICT=0
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate

WORKDIR /app

# Copy workspace manifests only (avoid COPY . . to exclude node_modules, .agents, mobile assets)
COPY package.json pnpm-workspace.yaml .npmrc pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared-types/package.json ./packages/shared-types/package.json
COPY packages/science-engine/package.json ./packages/science-engine/package.json
COPY apps/api/package.json ./apps/api/package.json

RUN pnpm install --frozen-lockfile --filter @forgestride/api... \
  --allow-build prisma \
  --allow-build @prisma/engines \
  --allow-build @prisma/client \
  --allow-build esbuild

COPY packages/shared-types ./packages/shared-types
COPY packages/science-engine ./packages/science-engine
COPY apps/api/tsconfig.json ./apps/api/tsconfig.json
COPY apps/api/prisma ./apps/api/prisma
COPY apps/api/src ./apps/api/src

RUN pnpm --filter @forgestride/api exec prisma generate \
  && pnpm --filter @forgestride/api run typecheck

ENV NODE_ENV=production
ENV PORT=3000

WORKDIR /app/apps/api
RUN chown -R node:node /app
ENV PATH="/app/apps/api/node_modules/.bin:/app/node_modules/.bin:${PATH}"
USER node

EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["tsx", "src/index.ts"]

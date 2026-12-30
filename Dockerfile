# One image runs Selverity anywhere: Render now, AWS (ECS/Fargate) later. Same image, different environment variables.
FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
RUN pnpm install --frozen-lockfile
RUN pnpm exec tsc -b && pnpm --filter @verity/web build && pnpm --filter @verity/console build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
USER node
EXPOSE 10000
ENV PORT=10000
# Migrations run on start when AUTO_MIGRATE=true; the server then serves the web app and the API (under /api).
CMD ["node", "apps/api/dist/server.js"]

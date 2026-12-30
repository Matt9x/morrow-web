FROM node:24-bookworm-slim
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.25.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.web.json ./
COPY packages/domain ./packages/domain
COPY packages/protocol ./packages/protocol
COPY packages/amap ./packages/amap
COPY packages/web-core ./packages/web-core
COPY packages/web-store ./packages/web-store
COPY packages/planner-engine ./packages/planner-engine
COPY services/planner-api ./services/planner-api
COPY apps/web ./apps/web
RUN pnpm install --frozen-lockfile --ignore-scripts && pnpm web:build
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4174
EXPOSE 4174
CMD ["node", "services/planner-api/src/server.ts"]

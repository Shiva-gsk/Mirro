FROM node:22-alpine

WORKDIR /app

COPY . .

RUN corepack enable
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @mirro/board-schema build \
    && pnpm --filter @mirro/contracts build \
    && pnpm --filter @mirro/backend build

ENV NODE_ENV=production

EXPOSE 8080

CMD ["node", "services/backend/dist/index.js"]

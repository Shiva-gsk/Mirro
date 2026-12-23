FROM node:22-alpine

WORKDIR /app

COPY tests/spikes/s5/deploy/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund

COPY tests/spikes/s5/deploy/hello-server.mjs ./hello-server.mjs

ENV NODE_ENV=production
ENV PORT=8080
EXPOSE 8080

CMD ["node", "hello-server.mjs"]

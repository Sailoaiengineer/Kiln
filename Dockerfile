# Kiln server image. Build: docker compose build   (or: docker build -t kiln-server .)
# Stage 1 builds the web app. Stage 2 is the server with production dependencies, running as the non-root `node` user.
# The image does not contain user code runners: those are separate per-run containers (see docs/DEPLOY.md).

FROM node:22-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.js ./
COPY src ./src
COPY public ./public
# src/sync/files.js shares the file-path logic with the server
COPY server/lib/project-files.js ./server/lib/
RUN npm run build

FROM node:22-slim AS server-deps
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-slim
# The docker CLI starts run and terminal containers through the mounted daemon socket.
COPY --from=docker:29-cli /usr/local/bin/docker /usr/local/bin/docker

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    KILN_DATA=/var/lib/kiln \
    KILN_DB=/var/lib/kiln/kiln.db \
    KILN_SANDBOX=docker \
    UV_THREADPOOL_SIZE=16
# UV_THREADPOOL_SIZE: password checks (scrypt) and file reads share these threads; 4 (Node's default) lets a burst of sign-ins slow file serving.

WORKDIR /app/server
COPY server ./
COPY --from=server-deps /app/server/node_modules ./node_modules
COPY --from=web /app/dist /app/dist
RUN mkdir -p /var/lib/kiln && chown node:node /var/lib/kiln

USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "--no-warnings=ExperimentalWarning", "index.js"]

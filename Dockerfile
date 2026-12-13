# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

FROM dependencies AS builder
# Build tooling needs devDependencies; the final server always runs in production.
ENV NODE_ENV=production LOCAL_PUSH_TEST=false
COPY vite.config.ts tsconfig.json ./
COPY src ./src
COPY static ./static
RUN npm run build

FROM node:24-bookworm-slim AS production-dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
# Runtime needs module metadata and dependency versions, not local npm commands.
ARG APP_VERSION
RUN node --input-type=module -e '\
  import fs from "node:fs"; \
  const { name, version, type, engines, dependencies } = JSON.parse(fs.readFileSync("package.json", "utf8")); \
  const manifest = { name, version: process.env.APP_VERSION || version, private: true, type, engines, dependencies }; \
  fs.writeFileSync("package.json", JSON.stringify(manifest, null, 2));'

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 PUSH_DATA_DIR=/data AUTH_MODE=access
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=builder /app/build ./build
RUN find build -type f -name '*.map' -delete
COPY --from=production-dependencies /app/package.json ./
COPY scripts/setup-push.mjs scripts/container-entrypoint.sh ./scripts/
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3000
ENTRYPOINT ["sh", "scripts/container-entrypoint.sh"]

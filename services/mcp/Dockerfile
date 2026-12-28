# Build from the repository root, because the service bundles shared website modules from src/lib:
#   docker build -f services/mcp/Dockerfile -t mcp .
# services/mcp/Dockerfile.dockerignore limits the context to the service and src/lib.
# One image serves both Cloud Run services; MCP_ROLE selects auth or resource.
FROM node:22-bookworm-slim AS build
WORKDIR /repo/services/mcp
COPY services/mcp/package.json services/mcp/package-lock.json ./
RUN npm ci
COPY services/mcp/build.mjs services/mcp/tsconfig.json ./
COPY services/mcp/src ./src
COPY services/mcp/scripts ./scripts
COPY src/lib /repo/src/lib
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
COPY services/mcp/package.json services/mcp/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
# Only the service entry point. The emulator-only Inspector harness (dist/local.js) stays out of the image.
COPY --from=build /repo/services/mcp/dist/index.js /repo/services/mcp/dist/index.js.map /repo/services/mcp/dist/auth-entry.js /repo/services/mcp/dist/auth-entry.js.map /repo/services/mcp/dist/resource-entry.js /repo/services/mcp/dist/resource-entry.js.map ./dist/
USER node
EXPOSE 8080
CMD ["node", "--enable-source-maps", "dist/index.js"]

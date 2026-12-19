# Build from the Scartigo folder (the parent of scartigo-backend) so the admin dashboard is bundled too:
#   docker build -f scartigo-backend/Dockerfile -t scartigo-api .
# ---- 1) build the admin dashboard ----
FROM node:22-alpine AS admin
WORKDIR /admin
COPY scartigo-admin/client/package*.json ./
RUN npm ci --no-audit --no-fund
COPY scartigo-admin/client/ ./
RUN npm run build

# ---- 2) API ----
FROM node:22-alpine
ENV NODE_ENV=production \
    SERVE_ADMIN_CLIENT=true \
    ADMIN_CLIENT_DIST=/app/admin-dist
WORKDIR /app
COPY scartigo-backend/package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY scartigo-backend/src ./src
COPY scartigo-backend/db ./db
COPY --from=admin /admin/dist ./admin-dist
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:${PORT:-4000}/health || exit 1
CMD ["node", "src/index.js"]

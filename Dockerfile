# syntax = docker/dockerfile:1

# Use the official Node.js 22 Alpine image as the base
FROM node:22-alpine AS base

# Install dependencies only when needed
FROM base AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app

COPY package.json package-lock.json ./
# Install exactly what package-lock.json records, with the same flags as the
# `Build & Test` CI gate (release.yml). `npm ci` fails if package.json and the
# lockfile disagree instead of silently re-resolving. Install scripts are
# skipped; the Prisma client is generated explicitly in the builder stage.
RUN npm ci --ignore-scripts --no-audit --no-fund

# Rebuild the source code only when needed
FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Set build-time environment variables with defaults
ARG NEXT_PUBLIC_APP_URL="https://family.ashbi.ca"
ARG DATABASE_URL="postgresql://placeholder:placeholder@localhost:5432/placeholder"
ENV NEXT_PUBLIC_APP_URL=${NEXT_PUBLIC_APP_URL}
ENV DATABASE_URL=${DATABASE_URL}
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

# Generate Prisma client
RUN npx prisma generate

# Build Next.js application
RUN npm run build

# Copy public files into standalone output so they're served by server.js
RUN cp -r /app/public /app/.next/standalone/public

# Production image
FROM base AS runner
WORKDIR /app

# Release identity for GET /api/version and the X-Release-Commit header on
# GET /api/health (src/lib/build-info.ts). release.yml passes RELEASE_SHA.
# Coolify passes SOURCE_COMMIT instead when its "include source commit in
# build" option is on (docs/runbooks/COOLIFY_DEPLOY.md). RELEASE_SHA wins when
# both are set. Declared in this last stage only, so a new commit does not
# invalidate the cached dependency and build layers.
ARG RELEASE_SHA
ARG SOURCE_COMMIT
ENV RELEASE_SHA=${RELEASE_SHA:-${SOURCE_COMMIT}}
LABEL org.opencontainers.image.revision=${RELEASE_SHA:-${SOURCE_COMMIT}}
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

# Install wget for health checks
RUN apk add --no-cache wget

# Create necessary directories and set permissions.
# /data/family-planner-uploads is the default UPLOAD_DIR. Creating it here,
# owned by the app user, means a fresh named Docker volume mounted on it (for
# example Coolify persistent storage) starts writable by uid 1001. A host bind
# mount (the VPS release path) replaces it and keeps the host's ownership.
RUN mkdir -p /app/.next/cache /data/family-planner-uploads
RUN chown -R nextjs:nodejs /app/.next /data/family-planner-uploads

# Copy public files
COPY --from=builder /app/public ./public

# Copy standalone Next.js output
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Copy migration script
COPY --from=builder /app/scripts/migrate.js /app/scripts/migrate.js
COPY --from=builder /app/database /app/database

# migrate.js needs `pg`. It resolves the copy in /app/node_modules that the
# standalone output already ships (the app's Prisma driver adapter uses the same
# locked version from package-lock.json), so nothing is downloaded at image
# build time. Fail the build here, not at container start, if the standalone
# output ever stops including it: then copy pg and its dependencies from the
# builder's node_modules explicitly.
RUN cd /app/scripts && node -e "const { Client } = require('pg'); if (typeof Client !== 'function') process.exit(1); console.log('pg for migrate.js:', require.resolve('pg'))"

# Copy entrypoint script
COPY --chown=nextjs:nodejs docker-entrypoint.sh /app/docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh

USER nextjs

EXPOSE 3000

# The container image is the PostgreSQL runtime (local compose, CI smoke tests
# and an approved rollback). Production servers must name their database
# explicitly (src/lib/storage-backend.ts).
ENV HEREWOVEN_STORAGE=postgres
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
ENV HOST="0.0.0.0"

# Health check for container orchestration
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/api/health || exit 1

ENTRYPOINT ["/app/docker-entrypoint.sh"]

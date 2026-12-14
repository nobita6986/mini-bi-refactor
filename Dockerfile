# Release builds should pin the base image to an immutable digest, e.g.:
# FROM node:22-bookworm-slim@sha256:<verified-digest> AS base
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable && corepack prepare pnpm@10.34.5 --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM deps AS builder
COPY . .
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_ZALO_OA_ID
ENV NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL
ENV NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=$NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
ENV NEXT_PUBLIC_ZALO_OA_ID=$NEXT_PUBLIC_ZALO_OA_ID
ENV SUPABASE_SECRET_KEY=build-placeholder
ENV DIRECT_ENTRY_API_ENABLED=false
ENV PIPELINE_CHECK_ENABLED=false
RUN pnpm build

FROM base AS runner
ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
WORKDIR /app
COPY --from=builder --chown=root:node /app/.next/standalone ./
COPY --from=builder --chown=root:node /app/.next/static ./.next/static
COPY --from=builder --chown=root:node /app/public ./public
RUN mkdir -p /app/.next/cache && chown root:node /app/.next/cache && chmod 0755 /app/.next/cache
USER node
EXPOSE 3000
CMD ["node", "--max-http-header-size=32768", "server.js"]

FROM deps AS migrations
ENV NODE_ENV=production
COPY --chown=root:node scripts/apply-migrations.mjs ./scripts/apply-migrations.mjs
COPY --chown=root:node scripts/lib/load-supabase-config.mjs ./scripts/lib/load-supabase-config.mjs
COPY --chown=root:node scripts/lib/migration-validation.mjs ./scripts/lib/migration-validation.mjs
COPY --chown=root:node scripts/lib/supabase-tls.mjs ./scripts/lib/supabase-tls.mjs
COPY --chown=root:node scripts/lib/wp10-7-3d-legacy-grants-archive.mjs ./scripts/lib/wp10-7-3d-legacy-grants-archive.mjs
COPY --chown=root:node supabase/migrations ./supabase/migrations
COPY --chown=root:node supabase/certs ./supabase/certs
USER node
ENTRYPOINT ["node", "scripts/apply-migrations.mjs"]

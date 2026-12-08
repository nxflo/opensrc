FROM oven/bun:1.2-slim AS builder

WORKDIR /app

# Install deps
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# Build web app
COPY src/ ./src/
RUN bun build src/apps/web/main.tsx --outdir dist/web --target browser --production --splitting --format=esm
RUN bunx @tailwindcss/cli -i src/apps/web/tailwind.css -o dist/web/tailwind.css --minify
COPY src/apps/web/index.html dist/web/index.html
COPY src/apps/web/favicon.png dist/web/favicon.png
COPY src/apps/web/favicon.ico dist/web/favicon.ico
COPY src/apps/web/logo-128.png dist/web/logo-128.png
COPY src/apps/web/logo-512.png dist/web/logo-512.png
COPY src/apps/web/logo-n.svg dist/web/logo-n.svg
COPY src/apps/web/logo-mark.svg dist/web/logo-mark.svg
COPY src/apps/web/logo.svg dist/web/logo.svg
COPY src/apps/web/favicon-16x16.png dist/web/favicon-16x16.png
COPY src/apps/web/favicon-32x32.png dist/web/favicon-32x32.png
COPY src/apps/web/og-image.png dist/web/og-image.png
COPY src/apps/web/apple-touch-icon.png dist/web/apple-touch-icon.png
COPY src/apps/web/datalayer.js dist/web/datalayer.js
COPY src/apps/web/nxflo-tracker.js dist/web/nxflo-tracker.js
COPY src/apps/web/nxflo-pixel.js dist/web/nxflo-pixel.js
COPY src/apps/web/nxflo-widget.js dist/web/nxflo-widget.js
RUN if [ -d src/apps/web/intel/data ]; then mkdir -p dist/web/intel/data && cp -R src/apps/web/intel/data/. dist/web/intel/data/; fi

# ── Runtime ────────────────────────────────────────────────────────────────
FROM oven/bun:1.2-slim

WORKDIR /app

# Copy deps and source
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY package.json ./
COPY src/ ./src/
COPY scripts/ ./scripts/

# Cloud Run sets PORT env var at runtime; default to 3001 for local dev
ENV PORT=3001

EXPOSE 3001

CMD ["bun", "run", "src/apps/daemon/run.ts"]

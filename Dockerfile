# Hugging Face Spaces (Docker SDK). Playwright image: Node + Chromium + its system libraries.
# Keep the tag in step with the "playwright" version in package-lock.json.
FROM mcr.microsoft.com/playwright:v1.65.1-noble

ENV NODE_ENV=production \
    PORT=7860 \
    TRACES_DIR=/app/traces

WORKDIR /app

COPY package.json package-lock.json ./
# Dev dependencies are included on purpose: the server runs TypeScript through tsx.
RUN npm ci --include=dev --no-audit --no-fund && npm cache clean --force

COPY tsconfig.json ./
COPY src ./src
COPY web ./web

# HF Spaces runs the container as uid 1000; traces are written at runtime.
RUN mkdir -p /app/traces && chown -R 1000:1000 /app
USER 1000

EXPOSE 7860
CMD ["node", "--import", "tsx", "src/main.ts"]

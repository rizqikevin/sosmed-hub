FROM node:22-bookworm-slim AS build

WORKDIR /app

COPY frontend/package*.json ./frontend/
RUN npm ci --prefix frontend

COPY . .
RUN npm run frontend:build

FROM node:22-bookworm-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY --from=build /app/backend ./backend
COPY --from=build /app/lib ./lib
COPY --from=build /app/public ./public
COPY --from=build /app/package.json ./package.json

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4310 \
    DATA_DIR=/app/data \
    IMPORT_BASE_DIR=/app/import

RUN mkdir -p /app/data /app/import

VOLUME ["/app/data", "/app/import"]
EXPOSE 4310

CMD ["node", "backend/app.js"]

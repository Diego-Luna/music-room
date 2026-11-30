# syntax=docker/dockerfile:1.7

# ─── Stage 1: build Flutter Web ───────────────────────────────────────────────
FROM --platform=linux/amd64 docker.io/instrumentisto/flutter:3.41 AS build
WORKDIR /app
ARG BACKEND_API_URL=http://localhost:3000
ARG GOOGLE_WEB_CLIENT_ID=
ARG FACEBOOK_APP_ID=

COPY pubspec.yaml pubspec.lock ./
RUN flutter pub get

COPY . .
RUN flutter build web --release \
  --dart-define=BACKEND_API_URL=${BACKEND_API_URL} \
  --dart-define=GOOGLE_WEB_CLIENT_ID=${GOOGLE_WEB_CLIENT_ID} \
  --dart-define=FACEBOOK_APP_ID=${FACEBOOK_APP_ID}

# ─── Stage 2: runtime (Nginx) ─────────────────────────────────────────────────
FROM docker.io/library/nginx:alpine AS runtime
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/build/web /usr/share/nginx/html
EXPOSE 80

HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:80/ >/dev/null || exit 1

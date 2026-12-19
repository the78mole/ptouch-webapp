# Build the static app, then serve it with Caddy.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY vite.config.js ./
COPY src ./src
ARG VITE_APP_VERSION=docker
ENV VITE_APP_VERSION=$VITE_APP_VERSION
# Served from the domain root here, not from /ptouch-webapp/ as on GitHub Pages.
RUN npm run build -- --base=/

FROM caddy:2-alpine
COPY docker/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv

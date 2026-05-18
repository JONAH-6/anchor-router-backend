# syntax=docker/dockerfile:1.7
# ---------- Production Dockerfile ----------
# Multi-stage build. Used by Fly.io / Railway / Render Docker mode / self-host.
# Render's "native Node" deploy uses package.json scripts directly and does NOT
# need this file.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY migrations ./migrations
EXPOSE 3001
RUN addgroup -S app && adduser -S app -G app && chown -R app:app /app
USER app
CMD ["node", "dist/index.js"]

# --- build stage: install production dependencies only --------------------
FROM node:20-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

# --- runtime stage: small, non-root ---------------------------------------
FROM node:20-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

# tini gives us proper PID-1 signal handling so SIGTERM reaches Node cleanly.
RUN apk add --no-cache tini

COPY --from=deps /app/node_modules ./node_modules
COPY package*.json ./
COPY src ./src

# Run as the built-in unprivileged `node` user, never root.
USER node
EXPOSE 8080

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/server.js"]

# ---------------------------------------------------------------------------
# Build stage: compiles the native modules and builds the client.
# Node 24 is the current LTS line (Node 20 reached end-of-life in April 2026).
# ---------------------------------------------------------------------------
FROM node:24-slim AS build

# Toolchain for native modules (better-sqlite3 is compiled from source)
RUN apt-get update && apt-get install -y python3 make g++ libsqlite3-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Dependencies are installed from the lockfiles with `npm ci`, so the image
# runs exactly the versions that were tested — not whatever happens to be the
# newest release in range on the day of the build.

# Server (runtime dependencies only)
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev --build-from-source

# Client (needs its dev dependencies to build)
COPY client/package.json client/package-lock.json ./client/
RUN cd client && npm ci

# Copy the rest of the application code
COPY . .

# Rewrite .env for production with placeholder for runtime injection
RUN printf "VITE_API_URL=/api\nVITE_BASE_URL=\nVITE_BACKEND_URL=\nVITE_MAPBOX_TOKEN=MAPBOX_TOKEN_PLACEHOLDER" > ./client/.env

# Build production frontend
RUN cd client && npm run build

# ---------------------------------------------------------------------------
# Runtime stage: the server, its installed modules and the built client.
# No compilers, no client node_modules.
# ---------------------------------------------------------------------------
FROM node:24-slim

# sqlite3 CLI is handy for inspecting or backing up the database in place
RUN apt-get update && apt-get install -y sqlite3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=build /app/server ./server
COPY --from=build /app/client/dist ./client/dist

# Create needed directories
RUN mkdir -p server/uploads/documents server/uploads/trips server/uploads/profiles server/db/data

# The app runs as the unprivileged node user (dropped to by the entrypoint).
# It needs to own the runtime-writable paths: uploads + database (bind-mounted
# volumes are re-chowned by the entrypoint on every start) and the built
# client assets the entrypoint rewrites for Mapbox token injection.
RUN chown -R node:node server/uploads server/db/data client/dist

# Copy and set permissions for entrypoint script
COPY docker-entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# Expose only the backend port (will serve static frontend)
EXPOSE 5000

# Environment variables
ENV NODE_ENV=production

# Use entrypoint script to inject runtime configuration
ENTRYPOINT ["docker-entrypoint.sh"]

# Command to run the production app
CMD ["node", "server/index.js"]

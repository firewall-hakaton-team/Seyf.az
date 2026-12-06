# syntax=docker/dockerfile:1
# Seyf sandbox: bundled static triage for recipient-consented detonation (#67).
# Build context = apps/sandbox. No dependencies: Node runs the TypeScript sources directly.
ARG NODE_IMAGE=node:24-alpine
FROM ${NODE_IMAGE}
WORKDIR /app
COPY package.json ./
COPY src ./src
ENV NODE_ENV=production PORT=8080
USER node
EXPOSE 8080
CMD ["node", "src/server.ts"]

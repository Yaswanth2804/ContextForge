FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates python3 make g++
COPY package*.json ./
COPY prisma ./prisma
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates
WORKDIR /app
COPY --from=build --chown=node:node /app /app
RUN chown node:node /app
USER node
ENV NODE_ENV=production
EXPOSE 3001
CMD ["node","dist/main.js"]

# Contexto de build: la raíz del repo (ver docker-compose.yml).
FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app

# Solo las dependencias de este servicio, usando el lockfile de la raíz (npm workspaces).
COPY package.json package-lock.json ./
COPY services/gateway/package.json services/gateway/
RUN npm ci --omit=dev --ignore-scripts --workspace services/gateway --include-workspace-root=false \
  && npm cache clean --force

COPY services/gateway/src services/gateway/src

USER node
WORKDIR /app/services/gateway
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8080/health > /dev/null || exit 1
CMD ["node", "src/index.js"]

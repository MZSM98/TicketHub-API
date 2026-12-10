# Contexto de build: la raíz del repo (ver docker-compose.yml).
FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app

# Solo las dependencias de este servicio, usando el lockfile de la raíz (npm workspaces).
COPY package.json package-lock.json ./
COPY services/common/package.json services/common/
COPY services/catalog/package.json services/catalog/
RUN npm ci --omit=dev --ignore-scripts --workspace services/common --workspace services/catalog --include-workspace-root=false \
  && npm cache clean --force

COPY services/common/src services/common/src
COPY services/catalog/src services/catalog/src

USER node
WORKDIR /app/services/catalog
EXPOSE 3002
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3002/health > /dev/null || exit 1
CMD ["node", "src/index.js"]

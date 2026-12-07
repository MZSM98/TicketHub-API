#!/usr/bin/env bash
set -euo pipefail

cd "${DEPLOY_DIR:-$HOME/TicketHub-API}"

if [ ! -f .env ]; then
  echo "Error: falta .env en $(pwd)" >&2
  exit 1
fi

git fetch origin main
git pull --ff-only origin main

# Asegura MySQL arriba y aplica migraciones idempotentes si existen
docker compose up -d --wait mysql
if compgen -G "db/migrations/*.sql" > /dev/null; then
  MYSQL_ROOT_PASSWORD="$(grep -E '^MYSQL_ROOT_PASSWORD=' .env | head -n1 | cut -d= -f2- | tr -d '\r"'\''')"
  for sql in db/migrations/*.sql; do
    echo "Aplicando migracion $sql..."
    docker compose exec -T -e MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql mysql -uroot tickethub_identity < "$sql"
  done
fi

docker compose up -d --build --wait --remove-orphans
docker image prune -f >/dev/null 2>&1 || true

for _ in $(seq 1 15); do
  if curl -fsS http://127.0.0.1:8080/api/v1/health; then
    echo ""
    echo "Despliegue en Azure completado correctamente."
    exit 0
  fi
  sleep 2
done

echo "Error: el API Gateway no respondio /health tras el despliegue." >&2
docker compose ps >&2
exit 1

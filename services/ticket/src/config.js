import { requiredEnv } from '@tickethub/common/env';
import { parseAllowedHosts } from '@tickethub/common/public-url';

function positiveNumber(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} no es un número válido`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 3005),
  internalToken: requiredEnv('INTERNAL_TOKEN'),
  internalTimeoutMs: positiveNumber('INTERNAL_TIMEOUT_MS', 3000),
  ticketSigningSecret: requiredEnv('TICKET_SIGNING_SECRET'),
  publicBaseUrl: (process.env.PUBLIC_BASE_URL ?? 'http://localhost:8080/api/v1').replace(/\/$/, ''),
  gatewaySecret: process.env.GATEWAY_FORWARD_SECRET ?? '',
  allowedHosts: parseAllowedHosts(process.env.PUBLIC_HOSTS_ALLOWED ?? ''),
  minio: {
    endpoint: requiredEnv('MINIO_ENDPOINT'),
    accessKey: requiredEnv('MINIO_ACCESS_KEY'),
    secretKey: requiredEnv('MINIO_SECRET_KEY'),
    bucket: process.env.MINIO_BUCKET_QR ?? 'tickets-qr',
  },
  services: {
    catalog: process.env.CATALOG_SERVICE_URL ?? 'http://catalog-service:3002',
    inventory: process.env.INVENTORY_SERVICE_URL ?? 'http://inventory-service:3003',
  },
};

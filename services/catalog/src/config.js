import { requiredSecret } from '@tickethub/common/env';
import { parseAllowedHosts } from '@tickethub/common/public-url';

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Falta la variable de entorno ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 3002),
  internalToken: required('INTERNAL_TOKEN'),
  publicBaseUrl: (process.env.PUBLIC_BASE_URL ?? 'http://localhost:8080/api/v1').replace(/\/$/, ''),
  gatewaySecret: requiredSecret('GATEWAY_FORWARD_SECRET'),
  allowedHosts: parseAllowedHosts(process.env.PUBLIC_HOSTS_ALLOWED),
  internalTimeoutMs: Number(process.env.INTERNAL_TIMEOUT_MS ?? 3000),
  minio: {
    endpoint: required('MINIO_ENDPOINT'),
    accessKey: required('MINIO_ACCESS_KEY'),
    secretKey: required('MINIO_SECRET_KEY'),
    bucket: required('MINIO_BUCKET_POSTERS'),
  },
  services: {
    identity: process.env.IDENTITY_SERVICE_URL ?? 'http://identity-service:3001',
    inventory: process.env.INVENTORY_SERVICE_URL ?? 'http://inventory-service:3003',
    purchase: process.env.PURCHASE_SERVICE_URL ?? 'http://purchase-service:3004',
    ticket: process.env.TICKET_SERVICE_URL ?? 'http://ticket-service:3005',
  },
};

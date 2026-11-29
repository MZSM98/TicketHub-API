import { serviceUnavailable } from '@tickethub/common/http';
import { config } from './config.js';

async function internalCall(base, path) {
  let res;
  try {
    res = await fetch(`${base}/api/v1${path}`, {
      headers: { 'x-internal-token': config.internalToken },
      signal: AbortSignal.timeout(config.internalTimeoutMs),
    });
  } catch {
    throw serviceUnavailable();
  }
  const text = await res.text().catch(() => '');
  return { status: res.status, body: parseJson(text) };
}

function parseJson(text) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

async function batchById(base, path, ids) {
  const unique = [...new Set(ids.filter((id) => id != null))];
  if (unique.length === 0) return new Map();
  const result = new Map();
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const { status, body } = await internalCall(base, `${path}?ids=${chunk.join(',')}`);
    if (status !== 200 || !Array.isArray(body)) throw serviceUnavailable();
    for (const item of body) result.set(item.id, item);
  }
  return result;
}

export const getEvents = (ids) => batchById(config.services.catalog, '/internal/events', ids);
export const getZones = (ids) => batchById(config.services.inventory, '/internal/zones', ids);
export const getSeats = (ids) => batchById(config.services.inventory, '/internal/seats', ids);

export async function isStaffAssigned(eventId, userId) {
  const { status } = await internalCall(
    config.services.catalog,
    `/internal/events/${eventId}/staff/${userId}`,
  );
  if (status === 200) return true;
  if (status === 404) return false;
  throw serviceUnavailable();
}

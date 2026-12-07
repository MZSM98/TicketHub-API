import { publicBaseUrl } from '@tickethub/common/public-url';
import { config } from './config.js';
import { query } from '@tickethub/common/db';
import { HttpError, parseId } from '@tickethub/common/http';

export const CATEGORIES = ['CONCERT', 'RECITAL', 'FESTIVAL', 'THEATER', 'SPORTS', 'OTHER'];
export const AGE_RESTRICTIONS = ['ALL_AGES', 'AGE_13_PLUS', 'AGE_16_PLUS', 'AGE_18_PLUS'];
export const STATUSES = ['DRAFT', 'PUBLISHED', 'CANCELLED'];

export const eventNotFound = () => new HttpError(404, 'EVENT_NOT_FOUND', 'El evento no existe');
export const venueNotFound = () => new HttpError(404, 'VENUE_NOT_FOUND', 'El recinto no existe');
export const notEventOwner = (eventId) =>
  new HttpError(403, 'NOT_EVENT_OWNER', 'Solo el organizador dueño del evento puede modificarlo', {
    eventId,
  });
export const invalidEventState = (status) =>
  new HttpError(409, 'INVALID_EVENT_STATE', 'El evento no se puede modificar en su estado actual', {
    status,
  });

const iso = (date) => date.toISOString().replace('.000Z', 'Z');

export const toSeconds = (date) => new Date(Math.floor(date.getTime() / 1000) * 1000);

export const likeContains = (text) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export const VENUE_COLUMNS =
  'id, name, address, city, state, country, postal_code, max_capacity, contact_phone, access_notes';

export const toVenue = (row) => ({
  id: row.id,
  name: row.name,
  address: row.address,
  city: row.city,
  state: row.state ?? null,
  country: row.country ?? null,
  postalCode: row.postal_code ?? null,
  maxCapacity: row.max_capacity ?? null,
  contactPhone: row.contact_phone ?? null,
  accessNotes: row.access_notes ?? null,
});

export const EVENT_SELECT = `SELECT e.id, e.organizer_id, e.title, e.description, e.category,
  e.starts_at, e.doors_open_at, e.ends_at, e.age_restriction, e.lineup, e.access_policy,
  e.poster_key, e.status, e.created_at, e.updated_at,
  v.id AS venue_id, v.name AS venue_name, v.address AS venue_address, v.city AS venue_city,
  v.state AS venue_state, v.country AS venue_country, v.postal_code AS venue_postal_code,
  v.max_capacity AS venue_max_capacity, v.contact_phone AS venue_contact_phone,
  v.access_notes AS venue_access_notes
  FROM events e JOIN venues v ON v.id = e.venue_id`;

export const publicBase = (req) =>
  publicBaseUrl(req.headers, {
    fallback: config.publicBaseUrl,
    gatewaySecret: config.gatewaySecret,
    allowedHosts: config.allowedHosts,
  });

export function toEvent(row, baseUrl = config.publicBaseUrl) {
  return {
    id: row.id,
    organizerId: row.organizer_id,
    title: row.title,
    description: row.description,
    category: row.category,
    startsAt: iso(row.starts_at),
    doorsOpenAt: row.doors_open_at ? iso(row.doors_open_at) : null,
    endsAt: row.ends_at ? iso(row.ends_at) : null,
    ageRestriction: row.age_restriction ?? 'ALL_AGES',
    lineup: row.lineup ?? null,
    accessPolicy: row.access_policy ?? null,
    status: row.status,
    posterUrl: row.poster_key ? `${baseUrl}/events/${row.id}/poster` : null,
    venue: {
      id: row.venue_id,
      name: row.venue_name,
      address: row.venue_address,
      city: row.venue_city,
      state: row.venue_state ?? null,
      country: row.venue_country ?? null,
      postalCode: row.venue_postal_code ?? null,
      maxCapacity: row.venue_max_capacity ?? null,
      contactPhone: row.venue_contact_phone ?? null,
      accessNotes: row.venue_access_notes ?? null,
    },
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export async function findEventRow(eventId) {
  const [row] = await query(`${EVENT_SELECT} WHERE e.id = ?`, [eventId]);
  return row ?? null;
}

export async function ownedEvent(req) {
  const eventId = parseId(req.params.eventId, eventNotFound);
  const row = await findEventRow(eventId);
  if (!row) throw eventNotFound();
  if (row.organizer_id !== req.auth.userId) throw notEventOwner(eventId);
  return row;
}

export async function visibleEvent(req) {
  const eventId = parseId(req.params.eventId, eventNotFound);
  const row = await findEventRow(eventId);
  if (!row) throw eventNotFound();
  const { auth } = req;
  const privileged =
    auth?.role === 'ADMIN' || (auth?.role === 'ORGANIZER' && auth.userId === row.organizer_id);
  if (!privileged && row.status === 'DRAFT') throw eventNotFound();
  if (!privileged && row.status === 'CANCELLED') {
    throw new HttpError(410, 'EVENT_CANCELLED', 'El evento ya no está disponible');
  }
  return row;
}

export const isRowReferenced = (err) => err?.errno === 1451;
export const isMissingParent = (err) => err?.errno === 1452;

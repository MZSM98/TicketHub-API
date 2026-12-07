import { randomUUID } from 'node:crypto';
import { query, transaction } from '@tickethub/common/db';
import { forbidden, HttpError, pageOf, serviceUnavailable } from '@tickethub/common/http';
import { publicBaseUrl } from '@tickethub/common/public-url';
import { config } from './config.js';
import { generateQrPng, signTicketToken, verifyTicketToken } from './qr.js';
import { getEvents, getSeats, getZones, isStaffAssigned } from './services.js';
import { getObject, putObject, removeObject } from './storage.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TICKET_COLUMNS =
  'id, purchase_id, user_id, event_id, zone_id, seat_id, signed_token, qr_key, access_gate, status, used_at, validated_by, issued_at';

export const ticketNotFound = () => new HttpError(404, 'TICKET_NOT_FOUND', 'El boleto no existe');

const iso = (value) => (value ? new Date(value).toISOString().replace(/\.\d+Z$/, 'Z') : null);

export const publicBase = (req) =>
  publicBaseUrl(req.headers, {
    fallback: config.publicBaseUrl,
    gatewaySecret: config.gatewaySecret,
    allowedHosts: config.allowedHosts,
  });

function parseUuid(raw) {
  if (typeof raw !== 'string' || !UUID_RE.test(raw)) throw ticketNotFound();
  return raw.toLowerCase();
}

async function findTicketRow(ticketId) {
  const [row] = await query(`SELECT ${TICKET_COLUMNS} FROM tickets WHERE id = ?`, [ticketId]);
  return row ?? null;
}

function toTicket(row, { events, zones, seats, baseUrl }) {
  const event = events.get(row.event_id);
  const zone = zones.get(row.zone_id);
  const seat = row.seat_id ? seats.get(row.seat_id) : null;
  if (!event || !zone || (row.seat_id && !seat)) throw serviceUnavailable();
  return {
    id: row.id,
    purchaseId: row.purchase_id,
    status: row.status,
    accessGate: row.access_gate ?? null,
    usedAt: iso(row.used_at),
    qrImageUrl: `${baseUrl}/tickets/${row.id}/qr`,
    signedToken: row.signed_token,
    event: {
      id: event.id,
      title: event.title,
      startsAt: event.startsAt,
      venueName: event.venue.name,
      city: event.venue.city,
      status: event.status,
    },
    zone: {
      id: zone.id,
      name: zone.name,
      type: zone.type,
    },
    seat: seat ? { id: seat.id, rowLabel: seat.rowLabel, seatNumber: seat.seatNumber } : null,
    issuedAt: iso(row.issued_at),
  };
}

function expandPlaces(eventId, items) {
  const places = [];
  for (const item of items) {
    if (item.seatId != null) {
      places.push({ zoneId: item.zoneId, seatId: item.seatId });
    } else {
      for (let i = 0; i < item.quantity; i++) {
        places.push({ zoneId: item.zoneId, seatId: null });
      }
    }
  }
  return places.map((place) => {
    const id = randomUUID();
    return {
      id,
      zoneId: place.zoneId,
      seatId: place.seatId,
      signedToken: signTicketToken(id, eventId),
      qrKey: `tickets/${eventId}/${id}.png`,
    };
  });
}

async function findPurchaseTicketIds(purchaseId) {
  const rows = await query('SELECT id FROM tickets WHERE purchase_id = ? ORDER BY issued_at, id', [
    purchaseId,
  ]);
  return rows.map((row) => row.id);
}

export async function issueTickets({ purchaseId, userId, eventId, items }) {
  const existing = await findPurchaseTicketIds(purchaseId);
  if (existing.length > 0) return { created: false, purchaseId, ticketIds: existing };

  const planned = expandPlaces(eventId, items);
  const uploadedKeys = [];

  try {
    for (const ticket of planned) {
      const png = await generateQrPng(ticket.signedToken);
      await putObject(ticket.qrKey, png, 'image/png');
      uploadedKeys.push(ticket.qrKey);
    }

    await transaction(async (conn) => {
      const placeholders = planned.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(',');
      const params = planned.flatMap((t) => [
        t.id,
        purchaseId,
        userId,
        eventId,
        t.zoneId,
        t.seatId,
        t.signedToken,
        t.qrKey,
      ]);
      await query(
        `INSERT INTO tickets (id, purchase_id, user_id, event_id, zone_id, seat_id, signed_token, qr_key)
         VALUES ${placeholders}`,
        params,
        conn,
      );
    });

    return { created: true, purchaseId, ticketIds: planned.map((t) => t.id) };
  } catch (err) {
    await Promise.all(uploadedKeys.map((key) => removeObject(key)));
    if (err?.code === 'ER_DUP_ENTRY') {
      const concurrent = await findPurchaseTicketIds(purchaseId);
      if (concurrent.length > 0) {
        return { created: false, purchaseId, ticketIds: concurrent };
      }
    }
    throw new HttpError(500, 'QR_GENERATION_FAILED', 'Error al generar el boleto digital');
  }
}

export async function listMyTickets(userId, { status, eventId, page, pageSize }, baseUrl) {
  const where = ['user_id = ?'];
  const params = [userId];
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (eventId) {
    where.push('event_id = ?');
    params.push(eventId);
  }
  const rows = await query(
    `SELECT ${TICKET_COLUMNS} FROM tickets WHERE ${where.join(' AND ')} ORDER BY issued_at DESC, id DESC`,
    params,
  );
  if (rows.length === 0) return pageOf([], 0, { page, pageSize });

  const events = await getEvents(rows.map((r) => r.event_id));
  const sorted = [...rows].sort((a, b) => {
    const startA = events.get(a.event_id)?.startsAt ?? '';
    const startB = events.get(b.event_id)?.startsAt ?? '';
    if (startA !== startB) return startB.localeCompare(startA);
    const issuedDiff = new Date(b.issued_at).getTime() - new Date(a.issued_at).getTime();
    if (issuedDiff !== 0) return issuedDiff;
    return b.id.localeCompare(a.id);
  });

  const offset = (page - 1) * pageSize;
  const slice = sorted.slice(offset, offset + pageSize);
  if (slice.length === 0) return pageOf([], rows.length, { page, pageSize });

  const [zones, seats] = await Promise.all([
    getZones(slice.map((r) => r.zone_id)),
    getSeats(slice.map((r) => r.seat_id)),
  ]);
  const items = slice.map((row) => toTicket(row, { events, zones, seats, baseUrl }));
  return pageOf(items, rows.length, { page, pageSize });
}

export async function getMyTicket(rawId, userId, baseUrl) {
  const row = await findTicketRow(parseUuid(rawId));
  if (!row) throw ticketNotFound();
  if (row.user_id !== userId) throw forbidden();

  const [events, zones, seats] = await Promise.all([
    getEvents([row.event_id]),
    getZones([row.zone_id]),
    getSeats([row.seat_id]),
  ]);
  return toTicket(row, { events, zones, seats, baseUrl });
}

export async function getMyTicketQr(rawId, userId) {
  const row = await findTicketRow(parseUuid(rawId));
  if (!row) throw ticketNotFound();
  if (row.user_id !== userId) throw forbidden();

  let object;
  try {
    object = await getObject(row.qr_key);
  } catch {
    throw serviceUnavailable();
  }
  if (!object) throw ticketNotFound();
  return object;
}

function conflictForStatus(row) {
  if (row.status === 'USED') {
    return new HttpError(409, 'ALREADY_USED', 'Acceso Denegado. El boleto ya fue usado', {
      ticketId: row.id,
      usedAt: iso(row.used_at),
    });
  }
  return new HttpError(409, 'TICKET_CANCELLED', 'Acceso Denegado. El boleto fue cancelado');
}

export async function validateTicket(eventId, qrToken, staffUserId) {
  const payload = verifyTicketToken(qrToken);
  if (!payload) {
    throw new HttpError(422, 'INVALID_SIGNATURE', 'Boleto Inválido');
  }

  const assigned = await isStaffAssigned(eventId, staffUserId);
  if (!assigned) {
    throw new HttpError(403, 'NOT_ASSIGNED', 'No está asignado a este evento');
  }

  const row = await findTicketRow(payload.tid);
  if (!row) {
    throw new HttpError(422, 'INVALID_SIGNATURE', 'Boleto Inválido');
  }
  if (row.event_id !== eventId) {
    throw new HttpError(422, 'WRONG_EVENT', 'Boleto Inválido. El boleto es de otro evento', {
      ticketEventId: row.event_id,
    });
  }
  if (row.status !== 'VALID') {
    throw conflictForStatus(row);
  }

  const [zones, seats] = await Promise.all([getZones([row.zone_id]), getSeats([row.seat_id])]);
  const zone = zones.get(row.zone_id);
  const seat = row.seat_id ? seats.get(row.seat_id) : null;
  if (!zone || (row.seat_id && !seat)) throw serviceUnavailable();

  const updated = await query(
    `UPDATE tickets
        SET status = 'USED', used_at = NOW(), validated_by = ?
      WHERE id = ? AND status = 'VALID'`,
    [staffUserId, row.id],
  );
  if (updated.affectedRows !== 1) {
    const current = await findTicketRow(row.id);
    if (!current) throw ticketNotFound();
    throw conflictForStatus(current);
  }

  const fresh = await findTicketRow(row.id);
  return {
    result: 'ACCESS_GRANTED',
    message: 'Acceso Permitido',
    ticket: {
      id: fresh.id,
      eventId: fresh.event_id,
      zoneName: zone.name,
      rowLabel: seat ? seat.rowLabel : null,
      seatNumber: seat ? seat.seatNumber : null,
      usedAt: iso(fresh.used_at),
      validatedBy: fresh.validated_by,
    },
  };
}

export async function cancelEventTickets(eventId) {
  const result = await query(
    `UPDATE tickets SET status = 'CANCELLED' WHERE event_id = ? AND status = 'VALID'`,
    [eventId],
  );
  return { eventId, cancelledCount: result.affectedRows };
}

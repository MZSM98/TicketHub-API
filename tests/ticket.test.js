import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  call,
  createOrganizer,
  createStaff,
  email,
  expectContract,
  GATEWAY,
  INTERNAL_TOKEN,
  INVENTORY,
  login,
  RUN,
  TICKET,
} from './helpers.js';

const internal = { 'x-internal-token': INTERNAL_TOKEN };
const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const inDays = (days) =>
  new Date(Date.now() + days * 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z');

let purchaseSeq = 900_000 + (Date.now() % 50_000);
const nextPurchaseId = () => ++purchaseSeq;

describe('TicketService (ticket.yaml)', () => {
  const s = {};

  async function createPublishedEvent({ organizerToken, title, startsAt }) {
    const event = await expectContract(
      'POST',
      '/organizer/events',
      201,
      {
        token: organizerToken,
        body: {
          venueId: s.venue.id,
          title,
          description: 'Evento de prueba para boletos',
          category: 'Concierto',
          startsAt,
        },
      },
      '/organizer/events',
    );
    const vip = await expectContract(
      'POST',
      `/events/${event.id}/zones`,
      201,
      {
        token: organizerToken,
        body: { name: 'VIP', type: 'NUMBERED', price: 1200 },
      },
      '/events/{eventId}/zones',
    );
    await expectContract(
      'POST',
      `/zones/${vip.id}/seats`,
      201,
      {
        token: organizerToken,
        body: { rows: [{ rowLabel: 'A', seatCount: 3 }] },
      },
      '/zones/{zoneId}/seats',
    );
    const seatMap = await expectContract(
      'GET',
      `/zones/${vip.id}/seats`,
      200,
      {},
      '/zones/{zoneId}/seats',
    );
    const general = await expectContract(
      'POST',
      `/events/${event.id}/zones`,
      201,
      {
        token: organizerToken,
        body: { name: 'General', type: 'GENERAL', price: 450, capacity: 50 },
      },
      '/events/{eventId}/zones',
    );
    await expectContract(
      'POST',
      `/organizer/events/${event.id}/publish`,
      200,
      { token: organizerToken },
      '/organizer/events/{eventId}/publish',
    );
    return {
      event,
      vip,
      general,
      seats: seatMap.rows[0].seats,
    };
  }

  before(async () => {
    const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    s.adminToken = admin.accessToken;

    const org = await createOrganizer(s.adminToken, `ticket-org-${RUN}`);
    s.organizerToken = org.token;

    const staff1 = await createStaff(s.organizerToken, `ticket-staff1-${RUN}`);
    const staff2 = await createStaff(s.organizerToken, `ticket-staff2-${RUN}`);
    s.staff1 = staff1;
    s.staff2 = staff2;

    s.venue = await expectContract('POST', '/venues', 201, {
      token: s.organizerToken,
      body: {
        name: `Foro Ticket ${RUN}`,
        address: 'Av. Vallarta 100',
        city: 'Zapopan',
        capacity: 500,
      },
    });

    const b1Email = email('ticket-buyer1');
    const b1 = await expectContract('POST', '/auth/register', 201, {
      body: {
        name: 'Comprador Boletos 1',
        email: b1Email,
        password: 'Password123!',
      },
    });
    s.buyer1Id = b1.id;
    s.buyer1Token = (await login(b1Email, 'Password123!')).accessToken;

    const b2Email = email('ticket-buyer2');
    const b2 = await expectContract('POST', '/auth/register', 201, {
      body: {
        name: 'Comprador Boletos 2',
        email: b2Email,
        password: 'Password123!',
      },
    });
    s.buyer2Id = b2.id;
    s.buyer2Token = (await login(b2Email, 'Password123!')).accessToken;

    s.evOlder = await createPublishedEvent({
      organizerToken: s.organizerToken,
      title: `Concierto Próximo ${RUN}`,
      startsAt: inDays(10),
    });
    s.evNewer = await createPublishedEvent({
      organizerToken: s.organizerToken,
      title: `Festival Posterior ${RUN}`,
      startsAt: inDays(25),
    });

    await expectContract(
      'POST',
      `/organizer/events/${s.evOlder.event.id}/staff`,
      201,
      { token: s.organizerToken, body: { userId: s.staff1.id } },
      '/organizer/events/{eventId}/staff',
    );
  });

  test('CU-10: comprador sin boletos recibe lista vacía', async () => {
    const page = await expectContract('GET', '/tickets/me', 200, { token: s.buyer2Token });
    assert.deepEqual(page.items, []);
    assert.equal(page.totalItems, 0);
  });

  test('CU-09: emisión interna crea boletos y es idempotente por purchaseId', async () => {
    const noAuth = await call('POST', '/internal/tickets/issue', {
      base: TICKET,
      body: { purchaseId: 1, userId: s.buyer1Id, eventId: s.evOlder.event.id, items: [] },
    });
    assert.equal(noAuth.res.status, 401);

    const purchaseId = nextPurchaseId();
    const payload = {
      purchaseId,
      userId: s.buyer1Id,
      eventId: s.evOlder.event.id,
      items: [
        { zoneId: s.evOlder.vip.id, seatId: s.evOlder.seats[0].id, quantity: 1 },
        { zoneId: s.evOlder.general.id, seatId: null, quantity: 2 },
      ],
    };

    const first = await call('POST', '/internal/tickets/issue', {
      base: TICKET,
      headers: internal,
      body: payload,
    });
    assert.equal(first.res.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.purchaseId, purchaseId);
    assert.equal(first.body.ticketIds.length, 3);
    s.firstTicketIds = first.body.ticketIds;

    const retry = await call('POST', '/internal/tickets/issue', {
      base: TICKET,
      headers: internal,
      body: payload,
    });
    assert.equal(retry.res.status, 200, JSON.stringify(retry.body));
    assert.deepEqual(retry.body.ticketIds, first.body.ticketIds);
  });

  test('Inventory GET /internal/seats devuelve fila y número de asiento', async () => {
    const seatId = s.evOlder.seats[0].id;
    const { res, body } = await call('GET', `/internal/seats?ids=${seatId}`, {
      base: INVENTORY,
      headers: internal,
    });
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.length, 1);
    assert.deepEqual(body[0], {
      id: seatId,
      zoneId: s.evOlder.vip.id,
      rowLabel: 'A',
      seatNumber: 1,
    });
  });

  test('CU-10: listar mis boletos ordenados por evento más reciente, detalle y descarga de QR PNG', async () => {
    const pNewer = nextPurchaseId();
    const issuedNewer = await call('POST', '/internal/tickets/issue', {
      base: TICKET,
      headers: internal,
      body: {
        purchaseId: pNewer,
        userId: s.buyer1Id,
        eventId: s.evNewer.event.id,
        items: [{ zoneId: s.evNewer.vip.id, seatId: s.evNewer.seats[0].id, quantity: 1 }],
      },
    });
    assert.equal(issuedNewer.res.status, 201);
    s.newerTicketId = issuedNewer.body.ticketIds[0];

    const list = await expectContract('GET', '/tickets/me', 200, { token: s.buyer1Token });
    assert.equal(list.totalItems, 4);
    assert.equal(list.items[0].event.id, s.evNewer.event.id);
    assert.equal(list.items[0].seat.rowLabel, 'A');
    assert.equal(list.items[0].seat.seatNumber, 1);

    const byEvent = await expectContract(
      'GET',
      `/tickets/me?eventId=${s.evOlder.event.id}`,
      200,
      { token: s.buyer1Token },
      '/tickets/me',
    );
    assert.equal(byEvent.totalItems, 3);

    const detail = await expectContract(
      'GET',
      `/tickets/${s.firstTicketIds[0]}`,
      200,
      { token: s.buyer1Token },
      '/tickets/{ticketId}',
    );
    assert.equal(detail.id, s.firstTicketIds[0]);
    assert.equal(detail.status, 'VALID');
    s.numberedToken = detail.signedToken;

    const qrRes = await fetch(`${GATEWAY}/tickets/${s.firstTicketIds[0]}/qr`, {
      headers: { authorization: `Bearer ${s.buyer1Token}` },
    });
    assert.equal(qrRes.status, 200);
    assert.match(qrRes.headers.get('content-type') ?? '', /^image\/png/);
    const qrBytes = Buffer.from(await qrRes.arrayBuffer());
    assert.deepEqual(qrBytes.subarray(0, 8), PNG_MAGIC);

    await expectContract(
      'GET',
      `/tickets/${s.firstTicketIds[0]}`,
      403,
      { token: s.buyer2Token },
      '/tickets/{ticketId}',
    );
    await expectContract(
      'GET',
      '/tickets/00000000-0000-4000-8000-000000000000',
      404,
      { token: s.buyer1Token },
      '/tickets/{ticketId}',
    );
  });

  test('CU-11: validación de QR, errores de rol/evento/firma y concurrencia', async () => {
    await expectContract('POST', '/tickets/validate', 403, {
      token: s.buyer1Token,
      body: { eventId: s.evOlder.event.id, qrToken: s.numberedToken },
    });

    const invalidSig = await expectContract('POST', '/tickets/validate', 422, {
      token: s.staff1.token,
      body: { eventId: s.evOlder.event.id, qrToken: 'token-falso' },
    });
    assert.equal(invalidSig.code, 'INVALID_SIGNATURE');

    const notAssigned = await expectContract('POST', '/tickets/validate', 403, {
      token: s.staff2.token,
      body: { eventId: s.evOlder.event.id, qrToken: s.numberedToken },
    });
    assert.equal(notAssigned.code, 'NOT_ASSIGNED');

    const newerDetail = await expectContract(
      'GET',
      `/tickets/${s.newerTicketId}`,
      200,
      { token: s.buyer1Token },
      '/tickets/{ticketId}',
    );
    const wrongEvent = await expectContract('POST', '/tickets/validate', 422, {
      token: s.staff1.token,
      body: { eventId: s.evOlder.event.id, qrToken: newerDetail.signedToken },
    });
    assert.equal(wrongEvent.code, 'WRONG_EVENT');
    assert.equal(wrongEvent.details.ticketEventId, s.evNewer.event.id);

    const [r1, r2] = await Promise.all([
      call('POST', '/tickets/validate', {
        token: s.staff1.token,
        body: { eventId: s.evOlder.event.id, qrToken: s.numberedToken },
      }),
      call('POST', '/tickets/validate', {
        token: s.staff1.token,
        body: { eventId: s.evOlder.event.id, qrToken: s.numberedToken },
      }),
    ]);
    const statuses = [r1.res.status, r2.res.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);

    const winner = r1.res.status === 200 ? r1.body : r2.body;
    const loser = r1.res.status === 409 ? r1.body : r2.body;
    assert.equal(winner.result, 'ACCESS_GRANTED');
    assert.equal(winner.ticket.zoneName, 'VIP');
    assert.equal(winner.ticket.rowLabel, 'A');
    assert.equal(winner.ticket.seatNumber, 1);
    assert.equal(loser.code, 'ALREADY_USED');

    await expectContract(
      'PATCH',
      `/events/${s.evOlder.event.id}/status`,
      200,
      { token: s.organizerToken, body: { status: 'CANCELLED' } },
      '/events/{eventId}/status',
    );
    const generalDetail = await expectContract(
      'GET',
      `/tickets/${s.firstTicketIds[1]}`,
      200,
      { token: s.buyer1Token },
      '/tickets/{ticketId}',
    );
    assert.equal(generalDetail.status, 'CANCELLED');
    const cancelledRes = await expectContract('POST', '/tickets/validate', 409, {
      token: s.staff1.token,
      body: { eventId: s.evOlder.event.id, qrToken: generalDetail.signedToken },
    });
    assert.equal(cancelledRes.code, 'TICKET_CANCELLED');
  });
});

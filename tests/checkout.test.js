import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { fakes, startFakes } from './fakes.js';
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  call,
  email,
  expectContract,
  findEmail,
  GATEWAY,
  login,
  RUN,
  temporaryPasswordFrom,
} from './helpers.js';

const inDays = (days) =>
  new Date(Date.now() + days * 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z');

describe('Checkout Session & Schema Enrichment', () => {
  const s = {};
  let fakeServer;

  before(async () => {
    fakeServer = await startFakes(
      Number(process.env.FAKES_PORT ?? 4100),
      process.env.INTERNAL_TOKEN,
    );
    s.adminToken = (await login(ADMIN_EMAIL, ADMIN_PASSWORD)).accessToken;

    const orgEmail = email('enrich-org');
    const orgCreated = await expectContract('POST', '/admin/organizers', 201, {
      token: s.adminToken,
      body: {
        name: 'Org Enriquecido',
        email: orgEmail,
        organizationName: 'Productora Enriquecida',
        phone: '+523311223344',
        taxId: 'XAXX010101000',
        businessName: 'Productora SA de CV',
        businessAddress: 'Av. Américas 100',
        businessCity: 'Guadalajara',
        websiteUrl: 'https://productora.example.com',
        organizerDescription: 'Conciertos y festivales',
      },
    });
    assert.equal(orgCreated.user.taxId, 'XAXX010101000');
    assert.equal(orgCreated.user.businessCity, 'Guadalajara');
    const orgPass = await temporaryPasswordFrom(await findEmail(orgEmail));
    s.orgToken = (await login(orgEmail, orgPass)).accessToken;

    const staffEmail = email('enrich-staff');
    const staffCreated = await expectContract('POST', '/organizer/staff', 201, {
      token: s.orgToken,
      body: {
        name: 'Staff Puerta',
        email: staffEmail,
        phone: '+523355667788',
        jobTitle: 'Control de Accesos',
      },
    });
    assert.equal(staffCreated.user.jobTitle, 'Control de Accesos');
    s.staffId = staffCreated.user.id;

    const buyerEmail = email('enrich-buyer');
    const buyer = await expectContract('POST', '/auth/register', 201, {
      body: {
        name: 'Comprador Enriquecido',
        email: buyerEmail,
        password: 'Password123!',
        phone: '+525500112233',
        birthDate: '1998-05-15',
        acceptedTerms: true,
      },
    });
    assert.equal(buyer.phone, '+525500112233');
    assert.equal(buyer.birthDate, '1998-05-15');
    assert.ok(buyer.acceptedTermsAt);
    s.buyerToken = (await login(buyerEmail, 'Password123!')).accessToken;

    const meUpdated = await expectContract('PATCH', '/users/me', 200, {
      token: s.buyerToken,
      body: { name: 'Comprador Actualizado', phone: '+525599887766' },
    });
    assert.equal(meUpdated.name, 'Comprador Actualizado');
    assert.equal(meUpdated.phone, '+525599887766');

    s.venue = await expectContract('POST', '/venues', 201, {
      token: s.orgToken,
      body: {
        name: `Arena Enriquecida ${RUN}`,
        address: 'Calz. Independencia 200',
        city: 'Guadalajara',
        state: 'Jalisco',
        country: 'México',
        postalCode: '44100',
        maxCapacity: 100,
        contactPhone: '+523300001111',
        accessNotes: 'Entrada por Puerta Norte',
      },
    });
    assert.equal(s.venue.maxCapacity, 100);
    assert.equal(s.venue.state, 'Jalisco');

    s.event = await expectContract('POST', '/events', 201, {
      token: s.orgToken,
      body: {
        venueId: s.venue.id,
        title: `Festival Enriquecido ${RUN}`,
        description: 'Evento con campos completos',
        category: 'FESTIVAL',
        doorsOpenAt: inDays(19),
        startsAt: inDays(20),
        endsAt: inDays(21),
        ageRestriction: 'AGE_18_PLUS',
        lineup: 'Banda A, Banda B',
        accessPolicy: 'No ingresar alimentos ni bebidas',
      },
    });
    assert.equal(s.event.ageRestriction, 'AGE_18_PLUS');
    assert.equal(s.event.lineup, 'Banda A, Banda B');

    const staffAssign = await expectContract(
      'PUT',
      `/events/${s.event.id}/staff/${s.staffId}`,
      200,
      {
        token: s.orgToken,
        body: { assignedGate: 'Puerta A', shiftNotes: 'Turno 18:00-23:00' },
      },
      '/events/{eventId}/staff/{userId}',
    );
    assert.equal(staffAssign.assignedGate, 'Puerta A');

    s.general = await expectContract(
      'POST',
      `/events/${s.event.id}/zones`,
      201,
      {
        token: s.orgToken,
        body: { name: 'General', type: 'GENERAL', price: '500.00', capacity: 80 },
      },
      '/events/{eventId}/zones',
    );

    const overflow = await call('POST', `/events/${s.event.id}/zones`, {
      token: s.orgToken,
      body: { name: 'Extra', type: 'GENERAL', price: '300.00', capacity: 30 },
    });
    assert.equal(overflow.res.status, 409);
    assert.equal(overflow.body.code, 'VENUE_CAPACITY_EXCEEDED');

    await expectContract(
      'PATCH',
      `/events/${s.event.id}/status`,
      200,
      { token: s.orgToken, body: { status: 'PUBLISHED' } },
      '/events/{eventId}/status',
    );
  });

  after(() => fakeServer?.close());

  test('Stripe Checkout Session: crear, idempotencia, verificar pendiente y confirmar pago', async () => {
    const reservation = await expectContract('POST', '/reservations', 201, {
      token: s.buyerToken,
      body: {
        eventId: s.event.id,
        items: [{ zoneId: s.general.id, quantity: 2 }],
      },
    });

    const created = await expectContract('POST', '/purchases/checkout-session', 201, {
      token: s.buyerToken,
      body: { reservationId: reservation.id },
    });
    assert.equal(created.reservationId, reservation.id);
    assert.equal(created.total, '1000.00');
    assert.ok(created.checkoutSessionId.startsWith('cs_fake_'));

    const fakeSession = fakes.stripe.checkoutSessions.get(created.checkoutSessionId);
    assert.equal(
      fakeSession.success_url,
      `${GATEWAY}/purchases/checkout-return/success?session_id={CHECKOUT_SESSION_ID}`,
    );
    assert.equal(fakeSession.cancel_url, `${GATEWAY}/purchases/checkout-return/cancel`);

    const pendingPage = await fetch(
      `${GATEWAY}/purchases/checkout-return/success?session_id=${created.checkoutSessionId}`,
    );
    assert.equal(pendingPage.status, 200);
    assert.match(pendingPage.headers.get('content-type') ?? '', /^text\/html/);
    const pendingHtml = await pendingPage.text();
    assert.match(pendingHtml, /Tu pago está en proceso/);
    assert.match(pendingHtml, /#0B0C16/);

    const cancelPage = await fetch(`${GATEWAY}/purchases/checkout-return/cancel`);
    assert.equal(cancelPage.status, 200);
    assert.match(await cancelPage.text(), /El pago no se completó/);

    const idempotent = await expectContract('POST', '/purchases/checkout-session', 201, {
      token: s.buyerToken,
      body: { reservationId: reservation.id },
    });
    assert.equal(idempotent.checkoutSessionId, created.checkoutSessionId);

    const pending = await expectContract(
      'POST',
      `/purchases/checkout-session/${created.checkoutSessionId}/verify`,
      200,
      { token: s.buyerToken },
      '/purchases/checkout-session/{sessionId}/verify',
    );
    assert.equal(pending.status, 'CHECKOUT_PENDING');

    fakeSession.payment_status = 'paid';

    const paidPage = await fetch(
      `${GATEWAY}/purchases/checkout-return/success?session_id=${created.checkoutSessionId}`,
    );
    assert.equal(paidPage.status, 200);
    const paidHtml = await paidPage.text();
    assert.match(paidHtml, /Tu pago se completó correctamente/);
    assert.match(paidHtml, /data:image\/png;base64,/);

    const paid = await expectContract(
      'POST',
      `/purchases/checkout-session/${created.checkoutSessionId}/verify`,
      200,
      { token: s.buyerToken },
      '/purchases/checkout-session/{sessionId}/verify',
    );
    assert.equal(paid.purchase.status, 'PAID');
    assert.equal(paid.purchase.subtotal, '1000.00');
    assert.equal(paid.purchase.serviceFee, '0.00');
    assert.equal(paid.purchase.taxAmount, '0.00');
    assert.equal(paid.ticketIssuance, 'ISSUED');
    assert.equal(paid.ticketIds.length, 2);
  });
});

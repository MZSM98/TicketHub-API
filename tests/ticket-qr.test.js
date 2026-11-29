import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

process.env.INTERNAL_TOKEN ??= 'test-internal-token';
process.env.TICKET_SIGNING_SECRET ??= 'test-ticket-signing-secret-32chars';
process.env.MINIO_ENDPOINT ??= 'http://localhost:9000';
process.env.MINIO_ACCESS_KEY ??= 'ticket-svc';
process.env.MINIO_SECRET_KEY ??= 'test-minio-secret';

const { generateQrPng, signTicketToken, verifyTicketToken } =
  await import('../services/ticket/src/qr.js');

describe('TicketService QR & JWS', () => {
  test('signTicketToken genera un JWS HS256 solo con tid y eid (sin datos personales)', () => {
    const tid = '3f1c9a6e-6b2d-4c8e-9a51-2f0d7c1e4b10';
    const token = signTicketToken(tid, 12);
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    assert.deepEqual(payload, { tid, eid: 12 });
    assert.deepEqual(verifyTicketToken(token), { tid, eid: 12 });
  });

  test('verifyTicketToken rechaza tokens manipulados o vacíos', () => {
    const token = signTicketToken('3f1c9a6e-6b2d-4c8e-9a51-2f0d7c1e4b10', 12);
    const [header, , sig] = token.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ tid: '3f1c9a6e-6b2d-4c8e-9a51-2f0d7c1e4b10', eid: 99 }),
    ).toString('base64url');
    assert.equal(verifyTicketToken(`${header}.${forgedPayload}.${sig}`), null);
    assert.equal(verifyTicketToken('no-es-un-jwt'), null);
    assert.equal(verifyTicketToken(''), null);
  });

  test('generateQrPng produce un buffer PNG válido', async () => {
    const token = signTicketToken('3f1c9a6e-6b2d-4c8e-9a51-2f0d7c1e4b10', 12);
    const png = await generateQrPng(token);
    assert.ok(Buffer.isBuffer(png));
    assert.ok(png.length > 100);
    assert.deepEqual(png.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  });
});

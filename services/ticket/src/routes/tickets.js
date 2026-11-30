import { Router } from 'express';
import {
  authenticate,
  PAGE_RULES,
  parseQuery,
  QUERY_ID_RULE,
  requireRole,
  validate,
} from '@tickethub/common/http';
import {
  getMyTicket,
  getMyTicketQr,
  listMyTickets,
  publicBase,
  validateTicket,
} from '../tickets.js';

export const router = Router();

const buyer = [authenticate, requireRole('BUYER')];
const staff = [authenticate, requireRole('STAFF')];

router.get('/tickets/me', ...buyer, async (req, res) => {
  const filters = parseQuery(req.query, {
    status: { enum: ['VALID', 'USED', 'CANCELLED'] },
    eventId: QUERY_ID_RULE,
    ...PAGE_RULES,
  });
  res.json(await listMyTickets(req.auth.userId, filters, publicBase(req)));
});

router.get('/tickets/:ticketId', ...buyer, async (req, res) => {
  res.json(await getMyTicket(req.params.ticketId, req.auth.userId, publicBase(req)));
});

router.get('/tickets/:ticketId/qr', ...buyer, async (req, res) => {
  const { stream, size, contentType } = await getMyTicketQr(req.params.ticketId, req.auth.userId);
  res.setHeader('content-type', contentType || 'image/png');
  if (size !== undefined) res.setHeader('content-length', String(size));
  stream.on('error', () => {
    if (!res.headersSent) res.status(503).end();
    else res.destroy();
  });
  stream.pipe(res);
});

router.post('/tickets/validate', ...staff, async (req, res) => {
  const { eventId, qrToken } = validate(req.body, {
    eventId: { type: 'id', required: true },
    qrToken: { type: 'string', minLength: 1, maxLength: 2048, required: true },
  });
  res.json(await validateTicket(eventId, qrToken, req.auth.userId));
});

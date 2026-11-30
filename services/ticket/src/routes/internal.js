import { Router } from 'express';
import { HttpError, parseId, requireInternal, validate } from '@tickethub/common/http';
import { cancelEventTickets, issueTickets } from '../tickets.js';

export const router = Router();

function parseItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'Algunos datos no son válidos, revise los campos marcados',
      {
        fields: [{ field: 'items', issue: rawItems === undefined ? 'required' : 'invalid_value' }],
      },
    );
  }
  return rawItems.map((item, i) => {
    const parsed = validate(item, {
      zoneId: { type: 'id', required: true },
      seatId: { type: 'id', required: false },
      quantity: { type: 'integer', minimum: 1, required: true },
    });
    const seatId = item.seatId ?? null;
    if (seatId !== null && parsed.quantity !== 1) {
      throw new HttpError(
        400,
        'VALIDATION_ERROR',
        'Algunos datos no son válidos, revise los campos marcados',
        { fields: [{ field: `items[${i}].quantity`, issue: 'invalid_value' }] },
      );
    }
    return { zoneId: parsed.zoneId, seatId, quantity: parsed.quantity };
  });
}

router.post('/internal/tickets/issue', requireInternal, async (req, res) => {
  const { purchaseId, userId, eventId } = validate(req.body, {
    purchaseId: { type: 'id', required: true },
    userId: { type: 'id', required: true },
    eventId: { type: 'id', required: true },
  });
  const items = parseItems(req.body?.items);
  const result = await issueTickets({ purchaseId, userId, eventId, items });
  res.status(result.created ? 201 : 200).json({
    purchaseId: result.purchaseId,
    ticketIds: result.ticketIds,
  });
});

router.post('/internal/events/:eventId/tickets/cancel', requireInternal, async (req, res) => {
  const eventId = parseId(req.params.eventId);
  res.json(await cancelEventTickets(eventId));
});

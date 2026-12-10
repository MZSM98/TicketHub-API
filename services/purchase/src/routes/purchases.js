import { Router } from 'express';
import { query } from '@tickethub/common/db';
import {
  authenticate,
  forbidden,
  HttpError,
  PAGE_RULES,
  pageOf,
  parseId,
  parseQuery,
  requireRole,
  validate,
} from '@tickethub/common/http';
import { isAllowedHost, parseAllowedHosts, publicBaseUrl } from '@tickethub/common/public-url';
import {
  createCheckoutSessionForReservation,
  resolveCheckoutReturnState,
  verifyCheckoutSessionForUser,
} from '../checkout.js';
import { renderCheckoutReturnPage } from '../checkout-return-html.js';
import { config } from '../config.js';
import { processPurchase, PURCHASE_COLUMNS, purchaseNotFound, toPurchase } from '../purchases.js';

export const router = Router();
const buyer = [authenticate, requireRole('BUYER')];
const allowedHosts = parseAllowedHosts(config.publicHostsAllowed);

router.post('/purchases', ...buyer, async (req, res) => {
  const body = validate(req.body, {
    reservationId: { type: 'id', required: true },
    paymentMethodToken: { type: 'string', required: true, minLength: 1, maxLength: 255 },
  });
  res.status(201).json(await processPurchase(req.auth.userId, body));
});

function assertSafeReturnUrl(field, rawUrl, publicBase) {
  if (!rawUrl) return;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'Algunos datos no son válidos, revise los campos marcados',
      {
        fields: [{ field, issue: 'invalid_url' }],
      },
    );
  }
  const baseHost = new URL(publicBase).hostname.toLowerCase();
  const host = parsed.hostname.toLowerCase();
  const okProtocol = parsed.protocol === 'http:' || parsed.protocol === 'https:';
  if (!okProtocol || (host !== baseHost && !isAllowedHost(host, allowedHosts))) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'Algunos datos no son válidos, revise los campos marcados',
      {
        fields: [{ field, issue: 'disallowed_host' }],
      },
    );
  }
}

router.post('/purchases/checkout-session', ...buyer, async (req, res) => {
  const body = validate(req.body, {
    reservationId: { type: 'id', required: true },
    successUrl: { type: 'string', trim: true, maxLength: 512, pattern: /^https?:\/\/.+/i },
    cancelUrl: { type: 'string', trim: true, maxLength: 512, pattern: /^https?:\/\/.+/i },
  });
  const publicBase = publicBaseUrl(req.headers, {
    fallback: config.publicBaseUrl,
    gatewaySecret: config.gatewaySecret,
    allowedHosts,
  });
  assertSafeReturnUrl('successUrl', body.successUrl, publicBase);
  assertSafeReturnUrl('cancelUrl', body.cancelUrl, publicBase);
  res
    .status(201)
    .json(await createCheckoutSessionForReservation(req.auth.userId, { ...body, publicBase }));
});

router.post('/purchases/checkout-session/:sessionId/verify', ...buyer, async (req, res) => {
  const sessionId = String(req.params.sessionId ?? '').trim();
  if (!sessionId || sessionId.length > 255) throw purchaseNotFound();
  res.json(await verifyCheckoutSessionForUser(req.auth.userId, sessionId));
});

router.get('/purchases/checkout-return/success', async (req, res) => {
  const state = await resolveCheckoutReturnState(req.query.session_id);
  res
    .set('Cache-Control', 'no-store')
    .type('text/html; charset=utf-8')
    .send(renderCheckoutReturnPage(state));
});

router.get('/purchases/checkout-return/cancel', (_req, res) => {
  res
    .set('Cache-Control', 'no-store')
    .type('text/html; charset=utf-8')
    .send(renderCheckoutReturnPage('cancelled'));
});

router.get('/purchases/me', ...buyer, async (req, res) => {
  const paging = parseQuery(req.query, PAGE_RULES);
  const [{ total }] = await query(
    "SELECT COUNT(*) AS total FROM purchases WHERE user_id = ? AND status = 'PAID'",
    [req.auth.userId],
  );
  const rows = await query(
    `SELECT ${PURCHASE_COLUMNS} FROM purchases WHERE user_id = ? AND status = 'PAID'
     ORDER BY created_at DESC, id DESC
     LIMIT ${paging.pageSize} OFFSET ${(paging.page - 1) * paging.pageSize}`,
    [req.auth.userId],
  );
  res.json(pageOf(rows.map(toPurchase), total, paging));
});

router.get('/purchases/:purchaseId', ...buyer, async (req, res) => {
  const id = parseId(req.params.purchaseId, purchaseNotFound);
  const [row] = await query(`SELECT ${PURCHASE_COLUMNS} FROM purchases WHERE id = ?`, [id]);
  if (!row) throw purchaseNotFound();
  if (row.user_id !== req.auth.userId) throw forbidden();
  res.json(toPurchase(row));
});

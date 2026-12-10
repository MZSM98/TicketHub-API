import { query, transaction } from '@tickethub/common/db';
import { forbidden, HttpError, serviceUnavailable } from '@tickethub/common/http';
import { claimPurchase, insertPurchaseItems, releaseClaim } from './attempts.js';
import { config } from './config.js';
import {
  createCheckoutSession as providerCreateSession,
  getCheckoutSession as providerGetSession,
  PaymentProviderError,
  PaymentUnavailableError,
  providerName,
  refund as providerRefund,
} from './payments/index.js';
import {
  ensurePurchaseRow,
  preflight,
  PURCHASE_COLUMNS,
  purchaseNotFound,
  toCents,
  toPurchase,
  waitForClaim,
} from './purchases.js';
import { confirmSale, getReservation } from './services.js';
import { issueFor } from './tickets.js';

function defaultReturnUrls(publicBase) {
  const base = (publicBase || config.publicBaseUrl).replace(/\/$/, '');
  return {
    successUrl: `${base}/purchases/checkout-return/success?session_id={CHECKOUT_SESSION_ID}`,
    cancelUrl: `${base}/purchases/checkout-return/cancel`,
  };
}

const iso = (date) => new Date(date).toISOString().replace('.000Z', 'Z');

function providerError(err) {
  if (err instanceof PaymentUnavailableError) {
    return new HttpError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', 'Pasarela no disponible');
  }
  if (err instanceof PaymentProviderError) {
    return new HttpError(502, 'PAYMENT_GATEWAY_ERROR', 'Pasarela no disponible');
  }
  return err;
}

export async function createCheckoutSessionForReservation(
  userId,
  { reservationId, successUrl, cancelUrl, publicBase },
) {
  const reservation = await preflight(userId, reservationId);
  const row = await ensurePurchaseRow(userId, reservation, 'CHECKOUT_PENDING');
  if (row.status === 'PAID') {
    throw new HttpError(409, 'RESERVATION_ALREADY_PAID', 'Esta reserva ya fue pagada', {
      purchaseId: row.id,
    });
  }
  const claim = await waitForClaim(row.id);
  try {
    const [fresh] = await query(`SELECT ${PURCHASE_COLUMNS} FROM purchases WHERE id = ?`, [row.id]);
    if (
      fresh.checkout_session_id &&
      fresh.checkout_url &&
      fresh.checkout_expires_at &&
      new Date(fresh.checkout_expires_at).getTime() > Date.now()
    ) {
      return {
        purchaseId: fresh.id,
        reservationId: fresh.reservation_id,
        checkoutSessionId: fresh.checkout_session_id,
        checkoutUrl: fresh.checkout_url,
        expiresAt: iso(fresh.checkout_expires_at),
        total: fresh.total,
        currency: fresh.currency,
      };
    }
    const defaults = defaultReturnUrls(publicBase);
    const idempotencyKey = `tickethub-${config.paymentNamespace}-checkout-${reservation.id}-p-${fresh.id}`;
    let session;
    try {
      session = await providerCreateSession({
        amountCents: toCents(fresh.total),
        currency: fresh.currency,
        purchaseId: fresh.id,
        reservationId: reservation.id,
        successUrl: successUrl || defaults.successUrl,
        cancelUrl: cancelUrl || defaults.cancelUrl,
        idempotencyKey,
        deployment: config.paymentNamespace,
      });
    } catch (err) {
      throw providerError(err);
    }
    await query(
      `UPDATE purchases
          SET status = 'CHECKOUT_PENDING',
              checkout_session_id = ?,
              checkout_url = ?,
              checkout_expires_at = ?
        WHERE id = ? AND status <> 'PAID'`,
      [session.id, session.url, session.expiresAt, fresh.id],
    );
    return {
      purchaseId: fresh.id,
      reservationId: fresh.reservation_id,
      checkoutSessionId: session.id,
      checkoutUrl: session.url,
      expiresAt: iso(session.expiresAt),
      total: fresh.total,
      currency: fresh.currency,
    };
  } finally {
    await releaseClaim(claim).catch(() => null);
  }
}

async function refundOrphanCheckout(row, paymentIntentId) {
  if (!paymentIntentId) return;
  try {
    await providerRefund({
      reference: paymentIntentId,
      idempotencyKey: `${config.paymentNamespace}:checkout-refund:${row.id}`,
    });
  } catch (err) {
    console.error(`No se pudo reembolsar checkout huérfano #${row.id}:`, err.message);
  }
  await query(
    "UPDATE purchases SET status = 'DECLINED', payment_provider = ?, payment_reference = ? WHERE id = ? AND status = 'CHECKOUT_PENDING'",
    [providerName, paymentIntentId, row.id],
  );
}

async function finalizePaidSession(row, paymentIntentId) {
  const sale = await confirmSale(row.reservation_id, row.id).catch(() => ({ status: 503 }));
  if (sale.status === 410) {
    await refundOrphanCheckout(row, paymentIntentId);
    throw new HttpError(410, 'RESERVATION_EXPIRED', 'Tiempo agotado');
  }
  if (sale.status === 409) {
    await refundOrphanCheckout(row, paymentIntentId);
    throw new HttpError(409, 'RESERVATION_NOT_ACTIVE', 'La reserva ya no está activa');
  }
  if (sale.status !== 200) throw serviceUnavailable();

  await transaction(async (conn) => {
    const updated = await query(
      `UPDATE purchases
          SET status = 'PAID',
              payment_provider = ?,
              payment_reference = ?,
              ticket_issuance = 'PENDING',
              ticket_next_retry_at = NOW(3)
        WHERE id = ? AND status <> 'PAID'`,
      [providerName, paymentIntentId, row.id],
      conn,
    );
    if (updated.affectedRows === 1) {
      await insertPurchaseItems(row.id, sale.body.items, conn);
    }
  });

  const [paid] = await query(`SELECT ${PURCHASE_COLUMNS} FROM purchases WHERE id = ?`, [row.id]);
  const tickets = await issueFor(row.id);
  return { purchase: toPurchase(paid), ...tickets };
}

export async function verifyCheckoutSessionForUser(userId, sessionId) {
  const [row] = await query(
    `SELECT ${PURCHASE_COLUMNS} FROM purchases WHERE checkout_session_id = ?`,
    [sessionId],
  );
  if (!row) throw purchaseNotFound();
  if (row.user_id !== userId) throw forbidden();

  if (row.status === 'PAID') {
    if (row.ticket_issuance === 'ISSUED') {
      return {
        purchase: toPurchase(row),
        ticketIssuance: 'ISSUED',
        ticketIds: Array.isArray(row.ticket_ids) ? row.ticket_ids : [],
      };
    }
    const tickets = await issueFor(row.id);
    return { purchase: toPurchase(row), ...tickets };
  }

  let session;
  try {
    session = await providerGetSession(sessionId);
  } catch (err) {
    throw providerError(err);
  }
  if (!session) throw purchaseNotFound();
  if (session.paymentStatus !== 'paid') {
    return { purchaseId: row.id, status: 'CHECKOUT_PENDING' };
  }

  const claim = await waitForClaim(row.id);
  try {
    const [fresh] = await query(`SELECT ${PURCHASE_COLUMNS} FROM purchases WHERE id = ?`, [row.id]);
    if (fresh.status === 'PAID') {
      const tickets =
        fresh.ticket_issuance === 'ISSUED'
          ? {
              ticketIssuance: 'ISSUED',
              ticketIds: Array.isArray(fresh.ticket_ids) ? fresh.ticket_ids : [],
            }
          : await issueFor(fresh.id);
      return { purchase: toPurchase(fresh), ...tickets };
    }
    return await finalizePaidSession(fresh, session.paymentIntent);
  } finally {
    await releaseClaim(claim).catch(() => null);
  }
}

export async function resolveCheckoutReturnState(rawSessionId) {
  const sessionId = typeof rawSessionId === 'string' ? rawSessionId.trim() : '';
  if (!sessionId || sessionId.length > 255) return 'unknown';
  const [row] = await query(
    `SELECT ${PURCHASE_COLUMNS} FROM purchases WHERE checkout_session_id = ?`,
    [sessionId],
  );
  if (!row) return 'unknown';
  try {
    const result = await verifyCheckoutSessionForUser(row.user_id, sessionId);
    return result.purchase?.status === 'PAID' ? 'paid' : 'pending';
  } catch {
    return 'unknown';
  }
}

export async function reconcileCheckoutRow(row) {
  if (!row.checkout_session_id) return;
  const claim = await claimPurchase(row.id);
  if (!claim) return;
  try {
    const session = await providerGetSession(row.checkout_session_id);
    if (!session) return;
    if (session.paymentStatus === 'paid') {
      await finalizePaidSession(row, session.paymentIntent);
      return;
    }
    const reservation = await getReservation(row.reservation_id).catch(() => null);
    if (reservation && reservation.status !== 'ACTIVE' && reservation.status !== 'CONFIRMED') {
      await query(
        "UPDATE purchases SET status = 'DECLINED' WHERE id = ? AND status = 'CHECKOUT_PENDING'",
        [row.id],
      );
    }
  } finally {
    await releaseClaim(claim).catch(() => null);
  }
}

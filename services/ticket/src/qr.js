import jwt from 'jsonwebtoken';
import QRCode from 'qrcode';
import { config } from './config.js';

export function signTicketToken(ticketId, eventId) {
  return jwt.sign({ tid: ticketId, eid: eventId }, config.ticketSigningSecret, {
    algorithm: 'HS256',
    noTimestamp: true,
  });
}

export function verifyTicketToken(token) {
  try {
    const payload = jwt.verify(token, config.ticketSigningSecret, { algorithms: ['HS256'] });
    if (
      !payload ||
      typeof payload !== 'object' ||
      typeof payload.tid !== 'string' ||
      !Number.isSafeInteger(payload.eid) ||
      payload.eid < 1
    ) {
      return null;
    }
    return { tid: payload.tid, eid: payload.eid };
  } catch {
    return null;
  }
}

export async function generateQrPng(signedToken) {
  return QRCode.toBuffer(signedToken, {
    type: 'png',
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 320,
  });
}

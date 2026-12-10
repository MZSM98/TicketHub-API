// /auth/**: registro (CU-01), login (CU-02), refresh con rotación y logout. Rutas públicas.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcrypt';
import { Router } from 'express';
import { config } from '../config.js';
import { query, transaction } from '@tickethub/common/db';
import { HttpError, validate } from '@tickethub/common/http';
import { sendPasswordResetEmail } from '../mail.js';
import { NEW_PASSWORD_RULE } from '../passwords.js';
import { hashToken, issueTokenPair, revokeAllRefreshTokens } from '../tokens.js';
import { hashPassword, insertUser, toUser, USER_COLUMNS } from '../users.js';

export const router = Router();

const NAME = { type: 'string', required: true, trim: true, minLength: 1, maxLength: 120 };
const EMAIL = { type: 'string', required: true, trim: true, maxLength: 255, format: 'email' };
const REFRESH_TOKEN = { type: 'string', required: true, minLength: 1, maxLength: 512 };

const invalidCredentials = () =>
  new HttpError(401, 'INVALID_CREDENTIALS', 'Credenciales inválidas');
export const accountSuspended = () =>
  new HttpError(403, 'ACCOUNT_SUSPENDED', 'Su cuenta está suspendida, contacte al administrador');
const invalidRefreshToken = () =>
  new HttpError(401, 'INVALID_REFRESH_TOKEN', 'Sesión expirada, inicie sesión de nuevo');

// Hash de una contraseña aleatoria: el login tarda lo mismo exista o no el correo.
const DUMMY_HASH = bcrypt.hashSync(randomBytes(16).toString('hex'), config.bcryptRounds);

function isValidCalendarDate(dateStr) {
  const [year, month, day] = dateStr.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

router.post('/auth/register', async (req, res) => {
  const body = validate(req.body, {
    name: NAME,
    email: EMAIL,
    password: NEW_PASSWORD_RULE,
    phone: { type: 'string', trim: true, maxLength: 20 },
    birthDate: { type: 'string', pattern: /^\d{4}-\d{2}-\d{2}$/ },
  });
  if (body.birthDate && !isValidCalendarDate(body.birthDate)) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'Algunos datos no son válidos, revise los campos marcados',
      {
        fields: [{ field: 'birthDate', issue: 'invalid_date' }],
      },
    );
  }
  if (req.body?.acceptedTerms !== undefined && typeof req.body.acceptedTerms !== 'boolean') {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'Algunos datos no son válidos, revise los campos marcados',
      {
        fields: [{ field: 'acceptedTerms', issue: 'invalid_type' }],
      },
    );
  }
  const user = await insertUser({
    name: body.name,
    email: body.email.toLowerCase(),
    passwordHash: await hashPassword(body.password),
    role: 'BUYER',
    phone: body.phone ?? null,
    birthDate: body.birthDate ?? null,
    acceptedTermsAt: req.body?.acceptedTerms ? new Date() : null,
  });
  res.status(201).json(toUser(user));
});

router.post('/auth/login', async (req, res) => {
  const body = validate(req.body, {
    email: EMAIL,
    password: { type: 'string', required: true },
  });
  const [row] = await query(`SELECT ${USER_COLUMNS}, password_hash FROM users WHERE email = ?`, [
    body.email,
  ]);
  const passwordOk = await bcrypt.compare(body.password, row?.password_hash ?? DUMMY_HASH);
  if (!row || row.deleted_at || !passwordOk) throw invalidCredentials();
  if (row.status === 'SUSPENDED') throw accountSuspended();
  const pair = await issueTokenPair(row);
  res.json({ ...pair, user: toUser(row) });
});

router.post('/auth/refresh', async (req, res) => {
  const { refreshToken } = validate(req.body, { refreshToken: REFRESH_TOKEN });
  const pair = await transaction(async (conn) => {
    const [row] = await query(
      `SELECT rt.id AS token_id, rt.revoked_at, rt.expires_at > NOW() AS live,
              u.id, u.role, u.status, u.employer_id, u.deleted_at
       FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = ? FOR UPDATE`,
      [hashToken(refreshToken)],
      conn,
    );
    if (!row || row.deleted_at) throw invalidRefreshToken();
    if (row.status === 'SUSPENDED') throw accountSuspended();
    if (row.revoked_at || !row.live) throw invalidRefreshToken();
    // Rotación: el token enviado queda revocado y se emite un par nuevo.
    await query('UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = ?', [row.token_id], conn);
    return issueTokenPair(row, conn);
  });
  res.json(pair);
});

router.post('/auth/logout', async (req, res) => {
  const { refreshToken } = validate(req.body, { refreshToken: REFRESH_TOKEN });
  // Idempotente: un token desconocido, vencido o ya revocado también responde 204.
  await query(
    'UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = ? AND revoked_at IS NULL',
    [hashToken(refreshToken)],
  );
  res.status(204).end();
});

const RESET_CODE_TTL_MS = 15 * 60 * 1000;
const RESET_MAX_ATTEMPTS = 5;
// Código temporal en memoria (sin cambios de esquema en BD): { codeHash, passwordHash, expiresAt, attempts }
const resetCodes = new Map();

const hashResetCode = (code) => createHash('sha256').update(code).digest();

const invalidResetCode = () =>
  new HttpError(401, 'INVALID_RESET_CODE', 'El código de verificación es inválido o expiró');

router.post('/auth/forgot-password', async (req, res) => {
  const body = validate(req.body, { email: EMAIL });
  const normalizedEmail = body.email.toLowerCase();
  const [row] = await query(`SELECT ${USER_COLUMNS}, password_hash FROM users WHERE email = ?`, [
    normalizedEmail,
  ]);
  if (row && !row.deleted_at && row.status !== 'SUSPENDED') {
    const now = Date.now();
    if (resetCodes.size > 1000) {
      for (const [key, entry] of resetCodes) {
        if (entry.expiresAt <= now) resetCodes.delete(key);
      }
    }
    const resetCode = String(randomInt(100000, 1000000));
    resetCodes.set(normalizedEmail, {
      codeHash: hashResetCode(resetCode),
      passwordHash: row.password_hash,
      expiresAt: now + RESET_CODE_TTL_MS,
      attempts: 0,
    });
    await sendPasswordResetEmail({ to: row.email, name: row.name, resetCode });
  }
  res.json({
    message: 'Si el correo está registrado, recibirás instrucciones para restablecer tu contraseña',
  });
});

router.post('/auth/reset-password', async (req, res) => {
  const body = validate(req.body, {
    email: EMAIL,
    code: {
      type: 'string',
      required: true,
      trim: true,
      minLength: 6,
      maxLength: 6,
      pattern: /^\d{6}$/,
    },
    newPassword: NEW_PASSWORD_RULE,
  });
  const normalizedEmail = body.email.toLowerCase();
  const [row] = await query(`SELECT ${USER_COLUMNS}, password_hash FROM users WHERE email = ?`, [
    normalizedEmail,
  ]);
  if (!row || row.deleted_at || row.status === 'SUSPENDED') throw invalidResetCode();

  const entry = resetCodes.get(normalizedEmail);
  if (!entry || entry.expiresAt <= Date.now() || entry.passwordHash !== row.password_hash) {
    resetCodes.delete(normalizedEmail);
    throw invalidResetCode();
  }

  const providedHash = hashResetCode(body.code);
  if (!timingSafeEqual(providedHash, entry.codeHash)) {
    entry.attempts += 1;
    if (entry.attempts >= RESET_MAX_ATTEMPTS) resetCodes.delete(normalizedEmail);
    throw invalidResetCode();
  }

  resetCodes.delete(normalizedEmail);
  const newHash = await hashPassword(body.newPassword);
  await transaction(async (conn) => {
    await query(
      'UPDATE users SET password_hash = ?, must_change_password = FALSE WHERE id = ?',
      [newHash, row.id],
      conn,
    );
    await revokeAllRefreshTokens(row.id, conn, null);
  });
  res.status(204).end();
});

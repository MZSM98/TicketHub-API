// Pruebas de integración de IdentityService a través del API Gateway (identity.yaml, gateway.yaml).
// Requieren el stack levantado; se ejecutan con `npm test` (ver README).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { authMode } from '../services/gateway/src/routes.js';
import { assertSchema, contractSecurity, responseSchema } from './contract.js';
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  call,
  email,
  expectContract,
  findEmail,
  IDENTITY,
  INTERNAL_TOKEN,
  jwtPayload,
  login,
  MAILPIT,
  temporaryPasswordFrom,
} from './helpers.js';

describe('Gateway: seguridad por ruta', () => {
  test('la tabla de rutas públicas del gateway coincide con security de los contratos', () => {
    for (const { method, path, mode } of contractSecurity()) {
      const concrete = path.replace('/api/v1', '').replace(/\{[^}]+\}/g, '1');
      assert.equal(authMode(method, concrete), mode, `${method} ${path}`);
    }
  });

  test('ruta protegida sin token o con token inválido -> 401 del gateway', async () => {
    await expectContract('GET', '/users/me', 401);
    await expectContract('GET', '/users/me', 401, { token: 'no-es-un-jwt' });
  });

  test('/internal/** no se enruta por el gateway -> 404', async () => {
    const { res, body } = await call('GET', '/internal/users/1', {
      headers: { 'x-internal-token': INTERNAL_TOKEN },
    });
    assert.equal(res.status, 404);
    assert.equal(body.code, 'NOT_FOUND');
  });
});

describe('IdentityService (identity.yaml)', () => {
  const buyer = { name: 'Ana López', email: email('buyer'), password: 'S3gura!2026' };
  const state = {};

  test('POST /auth/register -> 201 User; correo repetido -> 409; inválido -> 400', async () => {
    const user = await expectContract('POST', '/auth/register', 201, { body: buyer });
    assert.equal(user.role, 'BUYER');
    assert.equal(user.status, 'ACTIVE');
    assert.equal(user.mustChangePassword, false);
    assert.equal('deletedAt' in user, false);
    state.buyerId = user.id;

    const dup = await expectContract('POST', '/auth/register', 409, {
      body: { ...buyer, email: buyer.email.toUpperCase() },
    });
    assert.equal(dup.code, 'EMAIL_ALREADY_REGISTERED');

    const invalid = await expectContract('POST', '/auth/register', 400, {
      body: { name: '', email: 'no-es-correo', password: 'corta' },
    });
    assert.equal(invalid.code, 'VALIDATION_ERROR');
    assert.deepEqual(invalid.details.fields.map((f) => f.field).sort(), [
      'email',
      'name',
      'password',
    ]);
  });

  test('POST /auth/login -> 200 con tokens; contraseña mala o correo desconocido -> 401', async () => {
    const session = await login(buyer.email, buyer.password);
    assert.equal(session.tokenType, 'Bearer');
    assert.equal(session.expiresIn, 3600);
    assert.equal(session.refreshExpiresIn, 604800);
    const claims = jwtPayload(session.accessToken);
    assert.equal(claims.sub, String(state.buyerId));
    assert.equal(claims.role, 'BUYER');
    assert.equal('employerId' in claims, false);
    assert.equal(claims.exp - claims.iat, 3600);
    state.buyerSession = session;

    for (const body of [
      { email: buyer.email, password: 'incorrecta' },
      { email: email('nadie'), password: 'loquesea123' },
    ]) {
      const err = await expectContract('POST', '/auth/login', 401, { body });
      assert.equal(err.code, 'INVALID_CREDENTIALS');
    }
  });

  test('contraseña de 72 bytes UTF-8 como máximo: <= 72 caracteres pero > 72 bytes -> 400', async () => {
    const tooLong = 'ñ'.repeat(40); // 40 caracteres, 80 bytes
    const err = await expectContract('POST', '/auth/register', 400, {
      body: { name: 'Ñandú', email: email('bytes'), password: tooLong },
    });
    assert.deepEqual(err.details.fields, [{ field: 'password', issue: 'too_long' }]);
    assert.match(err.message, /72 bytes/);

    const change = await expectContract('PUT', '/users/me/password', 400, {
      token: state.buyerSession.accessToken,
      body: { currentPassword: buyer.password, newPassword: tooLong },
    });
    assert.deepEqual(change.details.fields, [{ field: 'newPassword', issue: 'too_long' }]);

    // Justo en el límite: 36 'á' = 72 bytes -> se acepta y funciona para iniciar sesión.
    const exact = { name: 'Límite', email: email('bytes72'), password: 'á'.repeat(36) };
    await expectContract('POST', '/auth/register', 201, { body: exact });
    await login(exact.email, exact.password);
  });

  test('GET /users/me con token -> 200 User', async () => {
    const me = await expectContract('GET', '/users/me', 200, {
      token: state.buyerSession.accessToken,
    });
    assert.equal(me.id, state.buyerId);
    assert.equal(me.email, buyer.email);
  });

  test('POST /auth/refresh rota el par; el refresh anterior queda rechazado', async () => {
    const old = state.buyerSession.refreshToken;
    const pair = await expectContract('POST', '/auth/refresh', 200, {
      body: { refreshToken: old },
    });
    assert.notEqual(pair.refreshToken, old);
    const again = await expectContract('POST', '/auth/refresh', 401, {
      body: { refreshToken: old },
    });
    assert.equal(again.code, 'INVALID_REFRESH_TOKEN');
    state.buyerSession = { ...state.buyerSession, ...pair };
    await expectContract('GET', '/users/me', 200, { token: pair.accessToken });
  });

  test('POST /auth/logout -> 204 (idempotente) y el refresh ya no sirve', async () => {
    const session = await login(buyer.email, buyer.password);
    const body = { refreshToken: session.refreshToken };
    await expectContract('POST', '/auth/logout', 204, { body });
    await expectContract('POST', '/auth/logout', 204, { body });
    await expectContract('POST', '/auth/logout', 204, { body: { refreshToken: 'desconocido' } });
    const err = await expectContract('POST', '/auth/refresh', 401, { body });
    assert.equal(err.code, 'INVALID_REFRESH_TOKEN');
    await expectContract('POST', '/auth/logout', 400, { body: {} });
  });

  test('PUT /users/me/password: actual incorrecta -> 401; cambio cierra las otras sesiones', async () => {
    const deviceA = await login(buyer.email, buyer.password);
    const deviceB = await login(buyer.email, buyer.password);
    const wrong = await expectContract('PUT', '/users/me/password', 401, {
      token: deviceA.accessToken,
      body: { currentPassword: 'incorrecta', newPassword: 'MiNueva!2026' },
    });
    assert.equal(wrong.code, 'INVALID_CREDENTIALS');

    await expectContract('PUT', '/users/me/password', 204, {
      token: deviceA.accessToken,
      body: {
        currentPassword: buyer.password,
        newPassword: 'MiNueva!2026',
        refreshToken: deviceA.refreshToken,
      },
    });
    buyer.password = 'MiNueva!2026';
    // El dispositivo que cambió la contraseña sigue; el otro debe iniciar sesión de nuevo.
    state.buyerSession = await expectContract('POST', '/auth/refresh', 200, {
      body: { refreshToken: deviceA.refreshToken },
    });
    await expectContract('POST', '/auth/refresh', 401, {
      body: { refreshToken: deviceB.refreshToken },
    });
    await expectContract('POST', '/auth/login', 401, {
      body: { email: buyer.email, password: 'S3gura!2026' },
    });
    await login(buyer.email, buyer.password);
  });

  test('admin: comprador en ruta de admin -> 403; admin lista usuarios con filtros', async () => {
    const forbidden = await expectContract('GET', '/admin/users', 403, {
      token: state.buyerSession.accessToken,
    });
    assert.equal(forbidden.code, 'FORBIDDEN');

    state.admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    const page = await expectContract(
      'GET',
      `/admin/users?q=${encodeURIComponent(buyer.email)}`,
      200,
      { token: state.admin.accessToken },
      '/admin/users',
    );
    assert.equal(page.totalItems, 1);
    assert.equal(page.items[0].id, state.buyerId);
    assert.equal('deletedAt' in page.items[0], false);

    const admins = await expectContract(
      'GET',
      '/admin/users?role=ADMIN&pageSize=5',
      200,
      { token: state.admin.accessToken },
      '/admin/users',
    );
    assert.ok(admins.items.every((u) => u.role === 'ADMIN'));
    assert.equal(admins.pageSize, 5);

    const bad = await expectContract(
      'GET',
      '/admin/users?pageSize=500&role=X',
      400,
      { token: state.admin.accessToken },
      '/admin/users',
    );
    assert.equal(bad.code, 'VALIDATION_ERROR');
    assert.deepEqual(bad.details.fields.map((f) => f.field).sort(), ['pageSize', 'role']);
  });

  test('admin: suspender -> login 403 y refresh 403; reactivar -> login 200', async () => {
    const path = `/admin/users/${state.buyerId}/status`;
    const template = '/admin/users/{userId}/status';
    const token = state.admin.accessToken;
    const suspended = await expectContract(
      'PATCH',
      path,
      200,
      { token, body: { status: 'SUSPENDED' } },
      template,
    );
    assert.equal(suspended.status, 'SUSPENDED');

    const err = await expectContract('POST', '/auth/login', 403, {
      body: { email: buyer.email, password: buyer.password },
    });
    assert.equal(err.code, 'ACCOUNT_SUSPENDED');
    const refresh = await expectContract('POST', '/auth/refresh', 403, {
      body: { refreshToken: state.buyerSession.refreshToken },
    });
    assert.equal(refresh.code, 'ACCOUNT_SUSPENDED');

    await expectContract('PATCH', path, 400, { token, body: { status: 'BORRADO' } }, template);
    const active = await expectContract(
      'PATCH',
      path,
      200,
      { token, body: { status: 'ACTIVE' } },
      template,
    );
    assert.equal(active.status, 'ACTIVE');
    // Suspender revocó los refresh tokens: el anterior ya no sirve aunque la cuenta esté activa.
    await expectContract('POST', '/auth/refresh', 401, {
      body: { refreshToken: state.buyerSession.refreshToken },
    });
    state.buyerSession = await login(buyer.email, buyer.password);
  });

  test('admin: sobre su propia cuenta -> 409 CANNOT_MODIFY_SELF', async () => {
    const token = state.admin.accessToken;
    const adminId = state.admin.user.id;
    const status = await expectContract(
      'PATCH',
      `/admin/users/${adminId}/status`,
      409,
      { token, body: { status: 'SUSPENDED' } },
      '/admin/users/{userId}/status',
    );
    assert.equal(status.code, 'CANNOT_MODIFY_SELF');
    const del = await expectContract(
      'DELETE',
      `/admin/users/${adminId}`,
      409,
      { token },
      '/admin/users/{userId}',
    );
    assert.equal(del.code, 'CANNOT_MODIFY_SELF');
  });

  test('POST /admin/organizers -> 201, correo de credenciales en Mailpit, login del organizador', async (t) => {
    const token = state.admin.accessToken;
    const organizer = {
      name: 'Carlos Méndez',
      email: email('organizador'),
      organizationName: 'Producciones Demo S.A. de C.V.',
    };
    const created = await expectContract('POST', '/admin/organizers', 201, {
      token,
      body: organizer,
    });
    assert.equal(created.credentialsEmailSent, true);
    assert.equal(created.user.role, 'ORGANIZER');
    assert.equal(created.user.organizationName, organizer.organizationName);
    assert.equal(created.user.mustChangePassword, true);

    const message = await findEmail(organizer.email);
    t.diagnostic(`Mailpit: "${message.Subject}" para ${message.To.map((to) => to.Address)}`);
    assert.equal(message.Subject, 'Tus credenciales de acceso a TicketHub');
    const tempPassword = await temporaryPasswordFrom(message);

    const session = await login(organizer.email, tempPassword);
    assert.equal(session.user.mustChangePassword, true);
    state.organizer = { ...organizer, id: created.user.id, session };

    await expectContract('POST', '/admin/organizers', 409, { token, body: organizer });
    await expectContract('POST', '/admin/organizers', 400, {
      token,
      body: { name: 'Sin organización', email: email('x') },
    });
    await expectContract('POST', '/admin/organizers', 403, {
      token: state.buyerSession.accessToken,
      body: { ...organizer, email: email('otro') },
    });
  });

  test('organizador da de alta personal; lo ve en /organizer/staff; el personal tiene employerId', async (t) => {
    const token = state.organizer.session.accessToken;
    const staff = { name: 'Luis Pérez', email: email('staff') };
    const created = await expectContract('POST', '/organizer/staff', 201, { token, body: staff });
    assert.equal(created.credentialsEmailSent, true);
    assert.equal(created.user.role, 'STAFF');
    assert.equal(created.user.employerId, state.organizer.id);
    assert.equal(created.user.mustChangePassword, true);

    const message = await findEmail(staff.email);
    t.diagnostic(`Mailpit: "${message.Subject}" para ${message.To.map((to) => to.Address)}`);
    const session = await login(staff.email, await temporaryPasswordFrom(message));
    const claims = jwtPayload(session.accessToken);
    assert.equal(claims.role, 'STAFF');
    assert.equal(claims.employerId, state.organizer.id);

    const list = await expectContract('GET', '/organizer/staff', 200, { token });
    assert.deepEqual(
      list.items.map((u) => u.email),
      [staff.email],
    );
    await expectContract('GET', '/organizer/staff', 403, { token: state.admin.accessToken });
    const bad = await expectContract(
      'GET',
      '/organizer/staff?status=BORRADO',
      400,
      { token },
      '/organizer/staff',
    );
    assert.deepEqual(bad.details.fields, [{ field: 'status', issue: 'invalid_value' }]);
    await expectContract('POST', '/organizer/staff', 409, { token, body: staff });

    // El organizador cambia su contraseña temporal: mustChangePassword pasa a false.
    state.staffId = created.user.id;
  });

  test('organizador cambia la contraseña temporal -> mustChangePassword false', async () => {
    const { session } = state.organizer;
    const tempPassword = await temporaryPasswordFrom(await findEmail(state.organizer.email));
    await expectContract('PUT', '/users/me/password', 204, {
      token: session.accessToken,
      body: { currentPassword: tempPassword, newPassword: 'Organiza!2026' },
    });
    const me = await expectContract('GET', '/users/me', 200, { token: session.accessToken });
    assert.equal(me.mustChangePassword, false);
  });

  test('admin: borrado lógico -> 204; login 401; oculto salvo includeDeleted; correo sigue ocupado', async () => {
    const token = state.admin.accessToken;
    const path = `/admin/users/${state.buyerId}`;
    await expectContract('DELETE', path, 204, { token }, '/admin/users/{userId}');
    await expectContract('DELETE', path, 404, { token }, '/admin/users/{userId}');

    const err = await expectContract('POST', '/auth/login', 401, {
      body: { email: buyer.email, password: buyer.password },
    });
    assert.equal(err.code, 'INVALID_CREDENTIALS');
    await expectContract('POST', '/auth/refresh', 401, {
      body: { refreshToken: state.buyerSession.refreshToken },
    });

    const q = `q=${encodeURIComponent(buyer.email)}`;
    const hidden = await expectContract('GET', `/admin/users?${q}`, 200, { token }, '/admin/users');
    assert.equal(hidden.totalItems, 0);
    const shown = await expectContract(
      'GET',
      `/admin/users?${q}&includeDeleted=true`,
      200,
      { token },
      '/admin/users',
    );
    assert.equal(shown.totalItems, 1);
    assert.match(shown.items[0].deletedAt, /Z$/);

    await expectContract('POST', '/auth/register', 409, { body: buyer });
    await expectContract(
      'DELETE',
      '/admin/users/999999999',
      404,
      { token },
      '/admin/users/{userId}',
    );
  });

  test('/internal directo en identity-service: con X-Internal-Token -> 200; sin él -> 401', async () => {
    const userSchema = responseSchema('GET', '/api/v1/users/me', 200);
    const headers = { 'x-internal-token': INTERNAL_TOKEN };
    const deleted = await call('GET', `/internal/users/${state.buyerId}`, {
      base: IDENTITY,
      headers,
    });
    assert.equal(deleted.res.status, 200);
    assertSchema(userSchema, deleted.body, 'GET /internal/users/{userId}');
    assert.match(deleted.body.deletedAt, /Z$/);

    const staff = await call('GET', `/internal/users/${state.staffId}`, {
      base: IDENTITY,
      headers,
    });
    assert.equal(staff.res.status, 200);
    assert.equal(staff.body.employerId, state.organizer.id);
    assert.equal(staff.body.deletedAt, null);

    const missing = await call('GET', '/internal/users/999999999', { base: IDENTITY, headers });
    assert.equal(missing.res.status, 404);

    for (const h of [{}, { 'x-internal-token': 'incorrecto' }]) {
      const denied = await call('GET', `/internal/users/${state.buyerId}`, {
        base: IDENTITY,
        headers: h,
      });
      assert.equal(denied.res.status, 401);
      assert.equal(denied.body.code, 'UNAUTHORIZED');
    }

    const stats = await call('GET', '/internal/stats/users', { base: IDENTITY, headers });
    assert.equal(stats.res.status, 200);
    assert.deepEqual(Object.keys(stats.body).sort(), ['byRole', 'suspended', 'total']);
    assert.deepEqual(Object.keys(stats.body.byRole).sort(), [
      'ADMIN',
      'BUYER',
      'ORGANIZER',
      'STAFF',
    ]);
    const sum = Object.values(stats.body.byRole).reduce((a, b) => a + b, 0);
    assert.equal(stats.body.total, sum);
    assert.ok(stats.body.byRole.ADMIN >= 1 && stats.body.byRole.STAFF >= 1);
  });

  test('POST /auth/forgot-password + /auth/reset-password: código de 6 dígitos de un solo uso y revoca sesiones', async () => {
    const resetEmail = email('reset-user');
    await expectContract('POST', '/auth/register', 201, {
      body: { name: 'Usuario Reset', email: resetEmail, password: 'Password123!' },
    });
    const sessionBefore = await login(resetEmail, 'Password123!');

    await expectContract('POST', '/auth/forgot-password', 200, {
      body: { email: 'no-existe@example.com' },
    });
    await expectContract('POST', '/auth/forgot-password', 200, {
      body: { email: resetEmail },
    });

    const msg = await findEmail(resetEmail);
    const mailRes = await fetch(`${MAILPIT}/api/v1/message/${msg.ID}`);
    const mailJson = await mailRes.json();
    const match = /Código de recuperación: (\d{6})/.exec(mailJson.Text ?? '');
    assert.ok(match, 'El correo debe incluir el código de 6 dígitos');
    assert.match(mailJson.HTML ?? '', /cid:tickethub-logo/);
    const resetCode = match[1];

    const wrongCode = resetCode === '000000' ? '111111' : '000000';
    const wrongRes = await expectContract('POST', '/auth/reset-password', 401, {
      body: { email: resetEmail, code: wrongCode, newPassword: 'ResetOk!2026' },
    });
    assert.equal(wrongRes.code, 'INVALID_RESET_CODE');

    await expectContract('POST', '/auth/reset-password', 204, {
      body: { email: resetEmail, code: resetCode, newPassword: 'ResetOk!2026' },
    });

    const reused = await expectContract('POST', '/auth/reset-password', 401, {
      body: { email: resetEmail, code: resetCode, newPassword: 'OtraPassword!2026' },
    });
    assert.equal(reused.code, 'INVALID_RESET_CODE');

    // Al agotar 5 intentos fallidos el código queda invalidado
    await expectContract('POST', '/auth/forgot-password', 200, {
      body: { email: resetEmail },
    });
    const msg2 = await findEmail(resetEmail);
    const mailRes2 = await fetch(`${MAILPIT}/api/v1/message/${msg2.ID}`);
    const mailJson2 = await mailRes2.json();
    const match2 = /Código de recuperación: (\d{6})/.exec(mailJson2.Text ?? '');
    assert.ok(match2, 'El segundo correo debe incluir el código de 6 dígitos');
    const secondCode = match2[1];
    const wrongCode2 = secondCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i += 1) {
      await expectContract('POST', '/auth/reset-password', 401, {
        body: { email: resetEmail, code: wrongCode2, newPassword: 'OtraPassword!2026' },
      });
    }
    const lockedOut = await expectContract('POST', '/auth/reset-password', 401, {
      body: { email: resetEmail, code: secondCode, newPassword: 'OtraPassword!2026' },
    });
    assert.equal(lockedOut.code, 'INVALID_RESET_CODE');

    const refreshed = await call('POST', '/auth/refresh', {
      body: { refreshToken: sessionBefore.refreshToken },
    });
    assert.equal(refreshed.res.status, 401);

    const logged = await login(resetEmail, 'ResetOk!2026');
    assert.ok(logged.accessToken);
  });
});

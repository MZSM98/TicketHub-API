import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';
import { config } from './config.js';

const { smtp } = config;
const LOGO_PATH = fileURLToPath(new URL('./assets/logo.png', import.meta.url));
const HAS_LOGO = existsSync(LOGO_PATH);

// Tiempos cortos: si el SMTP no responde, la cuenta se crea igual y se responde
// credentialsEmailSent: false antes de que venza el tiempo de espera del gateway.
const transporter = nodemailer.createTransport({
  host: smtp.host,
  port: smtp.port,
  secure: smtp.secure,
  auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined,
  connectionTimeout: 5_000,
  greetingTimeout: 5_000,
  socketTimeout: 5_000,
});

const ROLE_LABEL = { ORGANIZER: 'organizador', STAFF: 'personal de evento' };

function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function renderEmailHtml({ name, intro, boxTitle, items, note }) {
  const logoHtml = HAS_LOGO
    ? '<img src="cid:tickethub-logo" alt="TicketHub" width="140" style="display:block;margin:0 auto 20px;height:auto;" />'
    : '<h2 style="margin:0 0 20px;text-align:center;color:#242B2E;font-family:Arial,sans-serif;">TicketHub</h2>';

  const itemStyle = (code, mono) => {
    if (code) {
      return "padding:14px 12px;font-size:28px;font-weight:700;text-align:center;letter-spacing:8px;font-family:'Courier New',Courier,monospace;";
    }
    const monoStyle = mono
      ? "font-family:'Courier New',Courier,monospace;letter-spacing:0.3px;"
      : '';
    return `padding:10px 12px;font-size:14px;font-weight:600;word-break:break-all;${monoStyle}`;
  };

  const rowsHtml = items
    .map(
      ({ label, value, mono, code }) => `
        <tr>
          <td style="padding:6px 0;color:#475569;font-size:13px;font-weight:600;">${escapeHtml(label)}</td>
        </tr>
        <tr>
          <td style="padding:0 0 12px;">
            <div style="background-color:#FFFFFF;border:1px solid #CBD5E1;border-radius:8px;color:#0F172A;${itemStyle(code, mono)}">
              ${escapeHtml(value)}
            </div>
          </td>
        </tr>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="es">
  <body style="margin:0;padding:24px 12px;background-color:#F4F6F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#1E293B;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" style="max-width:520px;background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:14px;padding:28px 24px;" cellspacing="0" cellpadding="0">
            <tr>
              <td>
                ${logoHtml}
                <p style="margin:0 0 10px;font-size:16px;font-weight:600;color:#0F172A;">Hola ${escapeHtml(name)}:</p>
                <p style="margin:0 0 20px;font-size:14px;line-height:1.5;color:#334155;">${escapeHtml(intro)}</p>
                <div style="background-color:#F1F5F9;border:1px solid #CBD5E1;border-radius:12px;padding:16px 18px;margin:0 0 20px;">
                  <p style="margin:0 0 10px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;color:#475569;">${escapeHtml(boxTitle)}</p>
                  <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                    ${rowsHtml}
                  </table>
                </div>
                <p style="margin:0;font-size:13px;line-height:1.5;color:#64748B;">${escapeHtml(note)}</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function logoAttachment() {
  return HAS_LOGO
    ? [{ filename: 'tickethub-logo.png', path: LOGO_PATH, cid: 'tickethub-logo' }]
    : [];
}

/**
 * Envía las credenciales temporales (CU-15 y alta de personal). Regresa false si el SMTP falla,
 * para responder credentialsEmailSent: false. Nunca registra la contraseña.
 */
export async function sendCredentialsEmail({ to, name, role, temporaryPassword }) {
  const intro = `Se creó tu cuenta de ${ROLE_LABEL[role]} en TicketHub.`;
  const note =
    'Al iniciar sesión se te pedirá cambiar la contraseña. Si no esperabas este correo, ignóralo.';
  const text = [
    `Hola ${name}:`,
    '',
    intro,
    '',
    `Correo: ${to}`,
    `Contraseña temporal: ${temporaryPassword}`,
    '',
    note,
  ].join('\n');
  const html = renderEmailHtml({
    name,
    intro,
    boxTitle: 'Credenciales de acceso',
    items: [
      { label: 'Correo electrónico', value: to, mono: false },
      { label: 'Contraseña temporal', value: temporaryPassword, mono: true },
    ],
    note,
  });
  try {
    await transporter.sendMail({
      from: smtp.from,
      to,
      subject: 'Tus credenciales de acceso a TicketHub',
      text,
      html,
      attachments: logoAttachment(),
    });
    return true;
  } catch (error) {
    console.error(
      `No se pudo enviar el correo de credenciales a ${to}: ${error.code ?? error.message}`,
    );
    return false;
  }
}

export async function sendPasswordResetEmail({ to, name, resetCode }) {
  const intro = 'Recibimos una solicitud para restablecer tu contraseña en TicketHub.';
  const note =
    'Este código de verificación vence en 15 minutos y solo puede usarse una vez. Si no lo solicitaste, ignora este correo.';
  const text = [
    `Hola ${name}:`,
    '',
    intro,
    '',
    `Correo: ${to}`,
    `Código de recuperación: ${resetCode}`,
    '',
    note,
  ].join('\n');
  const html = renderEmailHtml({
    name,
    intro,
    boxTitle: 'Código de verificación',
    items: [
      { label: 'Correo electrónico', value: to, mono: false },
      { label: 'Código de verificación', value: resetCode, code: true },
    ],
    note,
  });
  try {
    await transporter.sendMail({
      from: smtp.from,
      to,
      subject: 'Restablece tu contraseña de TicketHub',
      text,
      html,
      attachments: logoAttachment(),
    });
    return true;
  } catch (error) {
    console.error(
      `No se pudo enviar el correo de recuperación a ${to}: ${error.code ?? error.message}`,
    );
    return false;
  }
}

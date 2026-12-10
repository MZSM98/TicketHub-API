import { readFileSync } from 'node:fs';

const logoBase64 = readFileSync(new URL('./assets/logo-tickethub.png', import.meta.url)).toString(
  'base64',
);

const PAGES = {
  paid: {
    pageTitle: 'Pago completado · TicketHub',
    accent: '#4DD0E1',
    icon: '<circle cx="24" cy="24" r="22" fill="rgba(23,162,184,0.16)" stroke="#4DD0E1" stroke-width="2.5"/><path d="M15 24.5l6 6 12-13" fill="none" stroke="#4DD0E1" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>',
    heading: 'Tu pago se completó correctamente',
    instruction:
      'Ya puedes volver a la aplicación de TicketHub para consultar tu compra y descargar tus boletos.',
  },
  pending: {
    pageTitle: 'Pago en proceso · TicketHub',
    accent: '#4DD0E1',
    icon: '<circle cx="24" cy="24" r="22" fill="rgba(23,162,184,0.16)" stroke="#4DD0E1" stroke-width="2.5"/><path d="M24 14v11l7 4" fill="none" stroke="#4DD0E1" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>',
    heading: 'Tu pago está en proceso',
    instruction:
      'Vuelve a la aplicación de TicketHub; en unos instantes se actualizará el estado de tu compra.',
  },
  cancelled: {
    pageTitle: 'Pago cancelado · TicketHub',
    accent: '#9CA3C7',
    icon: '<circle cx="24" cy="24" r="22" fill="rgba(156,163,199,0.14)" stroke="#9CA3C7" stroke-width="2.5"/><path d="M17 17l14 14M31 17L17 31" fill="none" stroke="#9CA3C7" stroke-width="3" stroke-linecap="round"/>',
    heading: 'El pago no se completó',
    instruction:
      'Cancelaste el pago en Stripe y no se realizó ningún cargo. Vuelve a la aplicación de TicketHub cuando quieras intentarlo de nuevo.',
  },
  unknown: {
    pageTitle: 'Volver a TicketHub · TicketHub',
    accent: '#4DD0E1',
    icon: '<circle cx="24" cy="24" r="22" fill="rgba(23,162,184,0.16)" stroke="#4DD0E1" stroke-width="2.5"/><path d="M24 15v10M24 31.5v.5" fill="none" stroke="#4DD0E1" stroke-width="3.2" stroke-linecap="round"/>',
    heading: 'Regresa a la aplicación',
    instruction:
      'No pudimos confirmar el pago desde esta página. Vuelve a la aplicación de TicketHub para revisar el estado de tu compra.',
  },
};

export function renderCheckoutReturnPage(state) {
  const view = PAGES[state] ?? PAGES.unknown;
  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${view.pageTitle}</title>
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body {
        min-height: 100%;
        background-color: #0B0C16;
        color: #E8EAF6;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      }
      body {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 32px 20px;
      }
      main {
        width: 100%;
        max-width: 440px;
        text-align: center;
      }
      .logo {
        display: block;
        width: 210px;
        max-width: 72%;
        height: auto;
        margin: 0 auto 36px;
      }
      .icon {
        display: block;
        width: 52px;
        height: 52px;
        margin: 0 auto 22px;
      }
      h1 {
        font-size: 24px;
        font-weight: 700;
        line-height: 1.3;
        color: #E8EAF6;
        margin-bottom: 14px;
      }
      p {
        font-size: 16px;
        line-height: 1.55;
        color: #B4B8D4;
      }
      .hint {
        margin-top: 28px;
        font-size: 13px;
        font-weight: 600;
        letter-spacing: 0.02em;
        color: ${view.accent};
      }
    </style>
  </head>
  <body>
    <main>
      <img class="logo" src="data:image/png;base64,${logoBase64}" alt="TicketHub" />
      <svg class="icon" viewBox="0 0 48 48" aria-hidden="true">${view.icon}</svg>
      <h1>${view.heading}</h1>
      <p>${view.instruction}</p>
      <p class="hint">Puedes cerrar esta pestaña y volver a TicketHub.</p>
    </main>
  </body>
</html>
`;
}

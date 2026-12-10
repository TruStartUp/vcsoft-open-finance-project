import type { ErrorRequestHandler } from "express";
import { toErrorBody } from "../errors.js";
import { escapeHtml, sendPage } from "../oauth/html.js";

interface ErrorText {
  title: string;
  text: string;
  link?: { href: string; label: string };
}

const SIGN_IN_AGAIN = { href: "/consumer/login", label: "Identificarme de nuevo" };
const PANEL = { href: "/consumer/authorizations", label: "Ir a «Mis autorizaciones»" };
const UNAVAILABLE: ErrorText = { title: "El servicio no está disponible en este momento", text: "Inténtalo de nuevo en unos minutos." };
const START_AGAIN = "Vuelve a la aplicación que te trajo hasta aquí e inicia la solicitud de nuevo.";

const TEXTS: Record<string, ErrorText> = {
  csrf_token_invalid: { title: "El formulario ya no es válido", text: "Por seguridad, vuelve a cargar la página e inténtalo de nuevo." },
  consumer_session_required: { title: "Tu sesión terminó", text: "Identifícate de nuevo para gestionar tus autorizaciones.", link: SIGN_IN_AGAIN },
  interaction_not_found: { title: "La solicitud de autorización no existe o venció", text: START_AGAIN },
  interaction_mismatch: { title: "Esta página no corresponde a tu solicitud de autorización", text: START_AGAIN },
  interaction_step_invalid: { title: "Este paso de la autorización ya no es válido", text: START_AGAIN },
  authorization_details_invalid: { title: "La solicitud de autorización está incompleta", text: START_AGAIN },
  authorization_already_decided: { title: "Ya respondiste esta solicitud", text: "Tu decisión quedó registrada. Puedes consultarla en «Mis autorizaciones».", link: PANEL },
  consent_request_expired: { title: "La solicitud de autorización venció", text: START_AGAIN },
  third_party_not_enabled: { title: "El tercero no está habilitado", text: "Este tercero no puede recibir autorizaciones en este momento." },
  consent_not_found: { title: "No encontramos esa autorización", text: "Revisa la lista de tus autorizaciones.", link: PANEL },
  rate_limited: { title: "Demasiados intentos", text: "Espera unos minutos antes de volver a intentarlo." },
  database_unavailable: UNAVAILABLE,
  data_source_unavailable: UNAVAILABLE,
  consumer_authentication_not_configured: { title: "Identificación no disponible", text: "La identificación del consumidor todavía no está configurada en este entorno." },
};

const FALLBACK: ErrorText = { title: "No pudimos completar la operación", text: "Inténtalo de nuevo en unos minutos." };
const INVALID_REQUEST: ErrorText = { title: "La solicitud no es válida", text: "Revisa los datos e inténtalo de nuevo." };

export const consumerHtmlErrors: ErrorRequestHandler = (err, req, res, _next) => {
  const { status, payload, headers } = toErrorBody(err);
  if (status >= 500) req.log?.error({ err }, "unhandled error");
  if (headers) res.set(headers);
  const text = TEXTS[payload.error] ?? (status < 500 ? INVALID_REQUEST : FALLBACK);
  const link = text.link ? `<p><a href="${escapeHtml(text.link.href)}">${escapeHtml(text.link.label)}</a></p>` : "";
  const body = `<h1>${escapeHtml(text.title)}</h1>
<p class="error" role="alert">${escapeHtml(text.text)}</p>
${link}
<p class="muted">Código de referencia: <code>${escapeHtml(payload.error)}</code></p>`;
  sendPage(res, text.title, body, status);
};

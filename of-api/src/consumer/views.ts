import type { ConsentWithThirdParty } from "../consents/consent-service.js";
import { effectiveStatus } from "../consents/lifecycle.js";
import type { CustomerDataAccessDetail } from "../oauth/authorization-details.js";
import { escapeHtml } from "../oauth/html.js";
import { STATUS_LABELS, categoryLabel, longDate, purposeLabel } from "./labels.js";

export interface Requester {
  name: string;
  thirdParty: { legalName: string; taxId: string };
}

export interface ConsentPresentation {
  third_party: { legal_name: string; tax_id: string };
  application: string;
  purpose: { code: string; label: string; description: string };
  data_categories: { code: string; label: string; description: string }[];
  valid_until: string;
  valid_until_text: string;
  terms_version: string;
}

export function presentConsentRequest(requester: Requester, detail: CustomerDataAccessDetail, termsVersion: string): ConsentPresentation {
  return {
    third_party: { legal_name: requester.thirdParty.legalName, tax_id: requester.thirdParty.taxId },
    application: requester.name,
    purpose: { code: detail.purpose, label: purposeLabel(detail.purpose), description: detail.purpose_description },
    data_categories: detail.datatypes.map((code) => ({ code, ...categoryLabel(code) })),
    valid_until: new Date(detail.expires_at).toISOString(),
    valid_until_text: longDate(detail.expires_at),
    terms_version: termsVersion,
  };
}

export function renderConsentScreen(p: ConsentPresentation, form: { uid: string; csrfToken: string }): string {
  const base = `/interaction/${encodeURIComponent(form.uid)}`;
  const csrf = `<input type="hidden" name="csrf_token" value="${escapeHtml(form.csrfToken)}">`;
  const categories = p.data_categories
    .map((category) => `<li><strong>${escapeHtml(category.label)}.</strong> ${escapeHtml(category.description)}</li>`)
    .join("");
  return `<h1>¿Autorizas a ${escapeHtml(p.third_party.legal_name)} a consultar tus datos?</h1>
<p>Revisa la solicitud. Solo se compartirá lo que aparece aquí y solo si la autorizas.</p>
<dl>
<dt>Quién solicita</dt>
<dd>${escapeHtml(p.third_party.legal_name)}, NIT ${escapeHtml(p.third_party.tax_id)}, a través de su aplicación «${escapeHtml(p.application)}».</dd>
<dt>Para qué</dt>
<dd>${escapeHtml(p.purpose.label)}: ${escapeHtml(p.purpose.description)}</dd>
<dt>Qué datos</dt>
<dd><ul>${categories}</ul></dd>
<dt>Hasta cuándo</dt>
<dd>Hasta el <time datetime="${escapeHtml(p.valid_until)}">${escapeHtml(p.valid_until_text)}</time>.</dd>
</dl>
<p class="notice">Puedes revocar esta autorización en cualquier momento desde «Mis autorizaciones». Si no la autorizas, el tercero no recibirá ningún dato.</p>
<p class="muted">Términos de la autorización, versión ${escapeHtml(p.terms_version)}.</p>
<div class="actions">
<form method="post" action="${base}/confirm">${csrf}<button type="submit">Autorizar</button></form>
<form method="post" action="${base}/abort">${csrf}<button type="submit" class="secondary">No autorizar</button></form>
</div>`;
}

function validity(consent: { validFrom: Date | null; validUntil: Date }): string {
  const until = longDate(consent.validUntil);
  return consent.validFrom ? `Desde el ${longDate(consent.validFrom)} hasta el ${until}` : `Hasta el ${until}`;
}

const NOTICES: Record<string, { kind: "success" | "error"; text: string }> = {
  revocada: { kind: "success", text: "La autorización quedó revocada. El tercero ya no puede consultar tus datos con ella." },
  "no-revocable": { kind: "error", text: "Esa autorización ya no está vigente, así que no hay nada que revocar." },
};

export function renderPanel(consents: ConsentWithThirdParty[], options: { csrfToken: string; notice?: string | undefined; now: Date }): string {
  const csrf = `<input type="hidden" name="csrf_token" value="${escapeHtml(options.csrfToken)}">`;
  const notice = options.notice ? NOTICES[options.notice] : undefined;
  const cards = consents
    .map((consent) => {
      const status = effectiveStatus(consent, options.now);
      const categories = consent.dataCategories.map((code) => `<li>${escapeHtml(categoryLabel(code).label)}</li>`).join("");
      const revocable = status === "ACTIVE" || status === "SUSPENDED";
      return `<section class="card" aria-labelledby="c-${consent.id}">
<h2 id="c-${consent.id}">${escapeHtml(consent.thirdParty.legalName)}</h2>
<p><span class="status">${STATUS_LABELS[status]}</span></p>
<dl>
<dt>NIT</dt><dd>${escapeHtml(consent.thirdParty.taxId)}</dd>
<dt>Para qué</dt><dd>${escapeHtml(purposeLabel(consent.purpose))}: ${escapeHtml(consent.purposeDescription)}</dd>
<dt>Qué datos</dt><dd><ul>${categories}</ul></dd>
<dt>Vigencia</dt><dd>${escapeHtml(validity(consent))}</dd>
</dl>
${
  revocable
    ? `<form method="post" action="/consumer/authorizations/${encodeURIComponent(consent.id)}/revoke">${csrf}<button type="submit" class="danger">Revocar esta autorización</button></form>`
    : ""
}
</section>`;
    })
    .join("");
  return `<h1>Mis autorizaciones</h1>
${notice ? `<p class="${notice.kind}" role="${notice.kind === "error" ? "alert" : "status"}">${escapeHtml(notice.text)}</p>` : ""}
${cards || "<p>No has dado ninguna autorización.</p>"}
<form method="post" action="/consumer/logout">${csrf}<button type="submit" class="secondary">Cerrar sesión</button></form>`;
}

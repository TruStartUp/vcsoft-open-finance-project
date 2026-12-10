import { useRef, useState, type FormEvent } from "react";
import { ApiError, describeError } from "../../api/http";
import { registerThirdParty } from "../../api/public";
import type { ThirdPartyDetail } from "../../api/types";
import { TextArea, TextField } from "../../components/Field";
import { SuccessNotice } from "../../components/Notice";
import { useConfig } from "../../config";
import {
  EMPTY_FORM,
  FIELD_LABELS,
  GRANT_TYPES,
  fieldForApiPath,
  validateRegistration,
  type FieldErrors,
  type FieldName,
  type GrantType,
  type RegistrationForm,
} from "../../lib/registration";
import { Link } from "../../router";

const GRANT_LABELS: Record<GrantType, string> = {
  authorization_code: "Código de autorización (consultas en nombre del consumidor)",
  refresh_token: "Token de refresco",
  client_credentials: "Credenciales del cliente (consentimientos y autogestión de la aplicación)",
};

interface ApiProblem {
  message: string;
  details: { field: string; message: string }[];
}

function apiProblem(error: unknown): ApiProblem {
  if (error instanceof ApiError && error.code === "third_party_already_registered") {
    return { message: "Ya existe un tercero registrado con ese NIT. Si necesitas otra aplicación, contacta a la entidad.", details: [] };
  }
  const details =
    error instanceof ApiError && Array.isArray(error.details)
      ? (error.details as { path?: unknown; message?: unknown }[]).map((detail) => {
          const path = String(detail.path ?? "");
          const field = fieldForApiPath(path);
          return { field: field ? FIELD_LABELS[field] : path || "Solicitud", message: String(detail.message ?? "") };
        })
      : [];
  return { message: details.length > 0 ? "La API rechazó la solicitud:" : describeError(error), details };
}

export function RegistrationPage() {
  const { apiBaseUrl } = useConfig();
  const [form, setForm] = useState<RegistrationForm>(EMPTY_FORM);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState<ApiProblem | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<ThirdPartyDetail | null>(null);
  const summary = useRef<HTMLDivElement>(null);

  const set = <K extends keyof RegistrationForm>(key: K) => (value: RegistrationForm[K]) => setForm((current) => ({ ...current, [key]: value }));
  const toggleGrant = (grant: GrantType, checked: boolean) =>
    setForm((current) => ({ ...current, grantTypes: checked ? [...current.grantTypes, grant] : current.grantTypes.filter((item) => item !== grant) }));

  const focusSummary = () => setTimeout(() => summary.current?.focus(), 0);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    const { errors: found, input } = validateRegistration(form);
    setErrors(found);
    if (!input) {
      focusSummary();
      return;
    }
    setSubmitting(true);
    try {
      setResult(await registerThirdParty(apiBaseUrl, input));
    } catch (error) {
      setProblem(apiProblem(error));
      focusSummary();
    } finally {
      setSubmitting(false);
    }
  };

  if (result) {
    const application = result.applications[0];
    return (
      <>
        <h1>Solicitud recibida</h1>
        <SuccessNotice>
          <p>
            La solicitud de <strong>{result.legal_name}</strong> quedó registrada y está <strong>pendiente de habilitación</strong>.
            Tu aplicación no podrá obtener tokens hasta que la entidad la habilite.
          </p>
        </SuccessNotice>
        <dl className="summary">
          <dt>Identificador del tercero</dt>
          <dd><code>{result.id}</code></dd>
          <dt>Identificador de la aplicación (client_id)</dt>
          <dd><code>{application?.client_id}</code></dd>
          <dt>Estado</dt>
          <dd>Pendiente de habilitación</dd>
        </dl>
        <p>
          Guarda el <code>client_id</code>: lo usarás como emisor de tus aserciones <code>private_key_jwt</code>. Mientras tanto,
          revisa la <Link to="/guia">guía de integración</Link> y el <Link to="/entorno-de-pruebas">entorno de pruebas</Link>.
        </p>
      </>
    );
  }

  const errorList = (Object.entries(errors) as [FieldName, string][]).filter(([, message]) => message);
  return (
    <>
      <h1>Solicitud de habilitación</h1>
      <p className="lead">
        Registra a tu empresa y su primera aplicación. La solicitud queda pendiente hasta que la entidad la valide y habilite
        al tercero.
      </p>

      <div ref={summary} tabIndex={-1} className="summary-anchor">
        {errorList.length > 0 ? (
          <div className="notice notice-error" role="alert">
            <p>Revisa los siguientes campos:</p>
            <ul>
              {errorList.map(([field, message]) => (
                <li key={field}>
                  <strong>{FIELD_LABELS[field]}:</strong> {message}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {problem ? (
          <div className="notice notice-error" role="alert">
            <p>{problem.message}</p>
            {problem.details.length > 0 ? (
              <ul>
                {problem.details.map((detail, index) => (
                  <li key={index}>
                    <strong>{detail.field}:</strong> {detail.message}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>

      <form onSubmit={submit} noValidate aria-describedby="form-hint">
        <p id="form-hint" className="hint">Todos los campos son obligatorios salvo la URI de notificaciones.</p>
        <fieldset>
          <legend>Empresa</legend>
          <TextField label="Razón social" name="legal_name" value={form.legalName} onChange={set("legalName")} error={errors.legalName} required autoComplete="organization" />
          <TextField label="NIT" name="tax_id" value={form.taxId} onChange={set("taxId")} error={errors.taxId} required hint="Con el dígito de verificación, por ejemplo 900123456-8." inputMode="numeric" />
          <TextField label="Correo de contacto" name="contact_email" type="email" value={form.contactEmail} onChange={set("contactEmail")} error={errors.contactEmail} required autoComplete="email" />
        </fieldset>

        <fieldset>
          <legend>Aplicación</legend>
          <TextField label="Nombre de la aplicación" name="client_name" value={form.clientName} onChange={set("clientName")} error={errors.clientName} required hint="Es el nombre que verá el consumidor en la pantalla de autorización." />
          <fieldset className="nested" aria-describedby={errors.grantTypes ? "grant-error" : undefined}>
            <legend>Tipos de concesión</legend>
            {GRANT_TYPES.map((grant) => (
              <div className="check" key={grant}>
                <input id={`grant-${grant}`} type="checkbox" checked={form.grantTypes.includes(grant)} onChange={(event) => toggleGrant(grant, event.target.checked)} />
                <label htmlFor={`grant-${grant}`}>{GRANT_LABELS[grant]}</label>
              </div>
            ))}
            {errors.grantTypes ? <p id="grant-error" className="field-error">{errors.grantTypes}</p> : null}
          </fieldset>
          <TextArea label="URI de redirección" name="redirect_uris" value={form.redirectUris} onChange={set("redirectUris")} error={errors.redirectUris} hint="Una por línea, https. Necesaria para el código de autorización." rows={3} monospace />

          <fieldset className="nested">
            <legend>Llave pública de la aplicación</legend>
            <p className="hint">Firma tus aserciones de cliente con ES256 o PS256. Publica solo la parte pública.</p>
            <div className="check">
              <input id="key-jwks" type="radio" name="key_mode" checked={form.keyMode === "jwks"} onChange={() => set("keyMode")("jwks")} />
              <label htmlFor="key-jwks">Pegar el JWKS</label>
            </div>
            <div className="check">
              <input id="key-jwks-uri" type="radio" name="key_mode" checked={form.keyMode === "jwks_uri"} onChange={() => set("keyMode")("jwks_uri")} />
              <label htmlFor="key-jwks-uri">Indicar la URI donde publico mi JWKS</label>
            </div>
            {form.keyMode === "jwks" ? (
              <TextArea label="JWKS" name="jwks" value={form.jwks} onChange={set("jwks")} error={errors.jwks} required rows={8} monospace hint={<>Un JSON con la forma <code>{'{"keys": [...]}'}</code>.</>} />
            ) : (
              <TextField label="URI del JWKS" name="jwks_uri" type="url" value={form.jwksUri} onChange={set("jwksUri")} error={errors.jwksUri} required />
            )}
          </fieldset>

          <TextField label="URI de notificaciones (opcional)" name="notification_uri" type="url" value={form.notificationUri} onChange={set("notificationUri")} error={errors.notificationUri} hint="Recibe los avisos firmados cuando un consentimiento deja de estar vigente o se reactiva." />
        </fieldset>

        <button type="submit" disabled={submitting}>
          {submitting ? "Enviando…" : "Enviar solicitud"}
        </button>
      </form>
    </>
  );
}

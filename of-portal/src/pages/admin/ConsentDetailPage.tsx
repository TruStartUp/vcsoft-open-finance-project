import { useEffect, useState } from "react";
import { describeError } from "../../api/http";
import type { ConsentDetail } from "../../api/types";
import { ErrorNotice, Loading, StatusBadge, SuccessNotice } from "../../components/Notice";
import { ReasonForm } from "../../components/ReasonForm";
import { formatDateTime } from "../../lib/format";
import { categoryLabel, consentStatusLabel, purposeLabel } from "../../lib/labels";
import { Link } from "../../router";
import { useAdmin, useThirdPartyName } from "./context";
import { HistoryTable } from "./HistoryTable";

interface Presented {
  third_party?: { legal_name?: string; tax_id?: string };
  application?: string;
  purpose?: { label?: string; description?: string };
  data_categories?: { label?: string; description?: string }[];
  valid_until_text?: string;
  terms_version?: string;
}

export function ConsentDetailPage({ id }: { id: string }) {
  const { api } = useAdmin();
  const name = useThirdPartyName();
  const [consent, setConsent] = useState<ConsentDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .getConsent(id)
      .then((detail) => active && setConsent(detail))
      .catch((err: unknown) => active && setError(describeError(err)));
    return () => {
      active = false;
    };
  }, [api, id]);

  const revoke = async (reason: string) => {
    setBusy(true);
    setError(null);
    try {
      setConsent(await api.revokeConsent(id, reason));
      setRevoking(false);
      setDone(true);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const back = (
    <p>
      <Link to="/admin/consentimientos">Volver a consentimientos</Link>
    </p>
  );
  if (!consent) return <>{back}{error ? <ErrorNotice>{error}</ErrorNotice> : <Loading />}</>;

  const presented = (consent.evidence?.presented ?? {}) as Presented;
  const revocable = consent.status === "active" || consent.status === "suspended";
  return (
    <>
      {back}
      <h1>Consentimiento</h1>
      <p><code>{consent.consent_id}</code></p>
      {done ? <SuccessNotice>El consentimiento quedó revocado. Los tokens emitidos con él dejaron de servir.</SuccessNotice> : null}
      {error ? <ErrorNotice>{error}</ErrorNotice> : null}
      <dl className="summary">
        <dt>Estado</dt>
        <dd><StatusBadge status={consent.status} label={consentStatusLabel(consent.status)} /></dd>
        <dt>Tercero</dt>
        <dd>
          <Link to={`/admin/terceros/${consent.third_party_id}`}>{name(consent.third_party_id)}</Link>
          {consent.client_id ? <span className="muted"> (aplicación <code>{consent.client_id}</code>)</span> : null}
        </dd>
        <dt>Consumidor</dt>
        <dd><code>{consent.subject_id}</code></dd>
        <dt>Propósito</dt>
        <dd>{purposeLabel(consent.purpose)}: {consent.purpose_description}</dd>
        <dt>Datos</dt>
        <dd>{consent.data_categories.map(categoryLabel).join(", ")}</dd>
        <dt>Vigencia</dt>
        <dd>
          {consent.valid_from ? `Desde ${formatDateTime(consent.valid_from)} ` : ""}hasta {formatDateTime(consent.expires_at)}
        </dd>
      </dl>

      {revocable ? (
        <section aria-labelledby="revocar">
          <h2 id="revocar">Revocación</h2>
          {revoking ? (
            <ReasonForm
              title="Revocar el consentimiento"
              confirmLabel="Confirmar revocación"
              reasonRequired
              danger
              busy={busy}
              onConfirm={(reason) => void revoke(reason)}
              onCancel={() => setRevoking(false)}
            />
          ) : (
            <button type="button" className="danger" onClick={() => setRevoking(true)}>
              Revocar
            </button>
          )}
        </section>
      ) : null}

      <section aria-labelledby="evidencia">
        <h2 id="evidencia">Evidencia</h2>
        {consent.evidence ? (
          <>
            <dl className="summary">
              <dt>Fecha de la decisión</dt>
              <dd>{formatDateTime(consent.evidence.captured_at)}</dd>
              <dt>Canal</dt>
              <dd>{consent.evidence.channel === "module_web" ? "Pantalla del módulo" : consent.evidence.channel}</dd>
              <dt>Versión de los términos</dt>
              <dd>{consent.evidence.terms_version}</dd>
              <dt>Navegador</dt>
              <dd>{consent.evidence.user_agent ?? "No registrado"}</dd>
              <dt>Dirección IP</dt>
              <dd>{consent.evidence.ip_address ?? "No registrada"}</dd>
            </dl>
            <h3>Lo que vio el consumidor</h3>
            <div className="card">
              <p>
                <strong>Quién solicita:</strong> {presented.third_party?.legal_name}, NIT {presented.third_party?.tax_id}, a través
                de «{presented.application}».
              </p>
              <p>
                <strong>Para qué:</strong> {presented.purpose?.label}: {presented.purpose?.description}
              </p>
              <p><strong>Qué datos:</strong></p>
              <ul>
                {(presented.data_categories ?? []).map((category, index) => (
                  <li key={index}>
                    <strong>{category.label}.</strong> {category.description}
                  </li>
                ))}
              </ul>
              <p>
                <strong>Hasta cuándo:</strong> {presented.valid_until_text}
              </p>
            </div>
          </>
        ) : (
          <p>Sin evidencia registrada.</p>
        )}
      </section>

      <section aria-labelledby="historial">
        <h2 id="historial">Historial</h2>
        <HistoryTable history={consent.status_history} statusLabel={consentStatusLabel} caption="Cambios de estado del consentimiento" />
      </section>
    </>
  );
}

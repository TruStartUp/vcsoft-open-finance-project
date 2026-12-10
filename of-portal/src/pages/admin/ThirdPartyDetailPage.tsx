import { useEffect, useState } from "react";
import { describeError } from "../../api/http";
import type { ThirdPartyAction, ThirdPartyDetail, ThirdPartyStatus } from "../../api/types";
import { ErrorNotice, Loading, StatusBadge, SuccessNotice } from "../../components/Notice";
import { ReasonForm } from "../../components/ReasonForm";
import { formatDateTime } from "../../lib/format";
import { ACTION_LABELS, thirdPartyStatusLabel } from "../../lib/labels";
import { Link } from "../../router";
import { useAdmin } from "./context";
import { HistoryTable } from "./HistoryTable";

export const ALLOWED_ACTIONS: Record<ThirdPartyStatus, ThirdPartyAction[]> = {
  pending: ["enable", "revoke"],
  enabled: ["suspend", "revoke"],
  suspended: ["enable", "revoke"],
  revoked: [],
};

const DONE: Record<ThirdPartyAction, string> = {
  enable: "El tercero quedó habilitado.",
  suspend: "El tercero quedó suspendido. Sus consentimientos vigentes se suspendieron.",
  revoke: "El tercero quedó revocado. Sus consentimientos se revocaron.",
};

const CONSEQUENCES: Record<ThirdPartyAction, string> = {
  enable: "Podrá obtener tokens. Si estaba suspendido, se reactivan sus consentimientos que sigan vigentes.",
  suspend: "Dejará de obtener tokens y sus consentimientos vigentes quedarán suspendidos.",
  revoke: "La revocación es definitiva: se revocan sus consentimientos y sus credenciales dejan de servir.",
};

export function ThirdPartyDetailPage({ id }: { id: string }) {
  const { api, refreshThirdParties } = useAdmin();
  const [thirdParty, setThirdParty] = useState<ThirdPartyDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<ThirdPartyAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .getThirdParty(id)
      .then((detail) => active && setThirdParty(detail))
      .catch((err: unknown) => active && setError(describeError(err)));
    return () => {
      active = false;
    };
  }, [api, id]);

  const run = async (action: ThirdPartyAction, reason: string) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setThirdParty(await api.changeThirdPartyStatus(id, action, reason || undefined));
      setDone(DONE[action]);
      setPending(null);
      refreshThirdParties();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  if (!thirdParty) {
    return (
      <>
        <p>
          <Link to="/admin/terceros">Volver a terceros</Link>
        </p>
        {error ? <ErrorNotice>{error}</ErrorNotice> : <Loading />}
      </>
    );
  }

  const actions = ALLOWED_ACTIONS[thirdParty.status] ?? [];
  return (
    <>
      <p>
        <Link to="/admin/terceros">Volver a terceros</Link>
      </p>
      <h1>{thirdParty.legal_name}</h1>
      {done ? <SuccessNotice>{done}</SuccessNotice> : null}
      {error ? <ErrorNotice>{error}</ErrorNotice> : null}
      <dl className="summary">
        <dt>Estado</dt>
        <dd>
          <StatusBadge status={thirdParty.status} label={thirdPartyStatusLabel(thirdParty.status)} />
          {thirdParty.status_reason ? <span className="muted"> {thirdParty.status_reason}</span> : null}
        </dd>
        <dt>NIT</dt>
        <dd>{thirdParty.tax_id}</dd>
        <dt>Correo de contacto</dt>
        <dd>{thirdParty.contact_email}</dd>
        <dt>Identificador</dt>
        <dd><code>{thirdParty.id}</code></dd>
        <dt>Registrado</dt>
        <dd>{formatDateTime(thirdParty.created_at)}</dd>
      </dl>

      <section aria-labelledby="acciones">
        <h2 id="acciones">Ciclo de vida</h2>
        {actions.length === 0 ? <p>Un tercero revocado no admite más cambios de estado.</p> : null}
        {pending ? (
          <ReasonForm
            title={`${ACTION_LABELS[pending]} a ${thirdParty.legal_name}`}
            confirmLabel={`Confirmar: ${ACTION_LABELS[pending]!.toLowerCase()}`}
            reasonRequired={pending !== "enable"}
            danger={pending !== "enable"}
            busy={busy}
            onConfirm={(reason) => void run(pending, reason)}
            onCancel={() => setPending(null)}
          />
        ) : (
          <div className="button-row">
            {actions.map((action) => (
              <button key={action} type="button" className={action === "enable" ? undefined : "danger"} onClick={() => setPending(action)}>
                {ACTION_LABELS[action]}
              </button>
            ))}
          </div>
        )}
        {pending ? <p className="muted">{CONSEQUENCES[pending]}</p> : null}
      </section>

      <section aria-labelledby="aplicaciones">
        <h2 id="aplicaciones">Aplicaciones</h2>
        {thirdParty.applications.map((application) => (
          <article key={application.client_id} className="card">
            <h3>{application.client_name}</h3>
            <dl className="summary">
              <dt>client_id</dt>
              <dd><code>{application.client_id}</code></dd>
              <dt>Estado</dt>
              <dd>{application.status === "active" ? "Activa" : "Deshabilitada"}</dd>
              <dt>Concesiones</dt>
              <dd>{application.grant_types.join(", ")}</dd>
              <dt>Alcances</dt>
              <dd>{application.scope}</dd>
              <dt>URI de redirección</dt>
              <dd>{application.redirect_uris.length > 0 ? application.redirect_uris.join(", ") : "Ninguna"}</dd>
              <dt>Llaves</dt>
              <dd>
                {application.jwks_uri ? (
                  <code>{application.jwks_uri}</code>
                ) : (
                  `${application.jwks?.keys.length ?? 0} ${application.jwks?.keys.length === 1 ? "llave registrada" : "llaves registradas"}`
                )}
              </dd>
              <dt>URI de notificaciones</dt>
              <dd>{application.notification_uri ? <code>{application.notification_uri}</code> : "No registrada"}</dd>
            </dl>
          </article>
        ))}
      </section>

      <section aria-labelledby="historial">
        <h2 id="historial">Historial de estados</h2>
        <HistoryTable history={thirdParty.status_history} statusLabel={thirdPartyStatusLabel} caption="Cambios de estado del tercero" />
      </section>
    </>
  );
}

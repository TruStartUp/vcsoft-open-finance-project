import { useState } from "react";
import { describeError } from "../../api/http";
import type { ChainVerification } from "../../api/types";
import { TextField } from "../../components/Field";
import { ErrorNotice, Loading, SuccessNotice } from "../../components/Notice";
import { formatDateTime, shortId } from "../../lib/format";
import { chainProblemLabel } from "../../lib/labels";
import { useAdmin, useThirdPartyName } from "./context";
import { FilterForm, LoadMore, toQuery } from "./FilterForm";
import { ThirdPartySelect } from "./ThirdPartySelect";
import { usePaged } from "./usePaged";

const EMPTY = { event_type: "", third_party_id: "", consent_id: "", subject_id: "" };

function Verification({ result }: { result: ChainVerification }) {
  if (result.intact) {
    return (
      <SuccessNotice>
        <p>
          <strong>La cadena está íntegra.</strong> Se verificaron {result.checked} registros.
        </p>
        {result.head ? (
          <p>
            Último registro: secuencia {result.head.sequence}, hash <code className="hash">{result.head.hash}</code>.
          </p>
        ) : null}
      </SuccessNotice>
    );
  }
  if (result.problem === "unknown_key") {
    return (
      <div className="notice notice-error" role="alert">
        <p>
          <strong>No se puede verificar el registro {result.broken_at}:</strong> se selló con la clave {result.key_id}, que ya no
          está configurada. No indica por sí solo una alteración: si esa clave existió, hay que volver a configurarla entre las
          anteriores; si nunca existió, el registro fue alterado.
        </p>
        <p>Registros verificados antes de ese punto: {result.checked}.</p>
      </div>
    );
  }
  return (
    <div className="notice notice-error" role="alert">
      <p>
        <strong>La cadena está rota en la secuencia {result.broken_at}:</strong> {chainProblemLabel(result.problem)}.
      </p>
      <p>
        Registros verificados antes del punto de ruptura: {result.checked}.
        {result.expected ? ` Se esperaba la secuencia ${result.expected}.` : ""}
      </p>
    </div>
  );
}

export function AccessLogPage() {
  const { api } = useAdmin();
  const name = useThirdPartyName();
  const [filter, setFilter] = useState(EMPTY);
  const list = usePaged((after) => api.listAccessLog({ ...toQuery(filter), after }), (page) => page.next_after, JSON.stringify(filter));
  const [verification, setVerification] = useState<ChainVerification | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const verify = async () => {
    setVerifying(true);
    setVerifyError(null);
    setVerification(null);
    try {
      setVerification(await api.verifyAccessLog());
    } catch (err) {
      setVerifyError(describeError(err));
    } finally {
      setVerifying(false);
    }
  };

  return (
    <>
      <h1>Registro de accesos</h1>
      <p>
        Cada acceso, rechazo, consentimiento y revocación queda en una cadena de registros firmada: cada registro incluye el
        hash del anterior, de modo que una alteración o un borrado rompen la cadena.
      </p>
      <section aria-labelledby="integridad" className="card">
        <h2 id="integridad">Integridad</h2>
        <button type="button" onClick={() => void verify()} disabled={verifying}>
          {verifying ? "Verificando…" : "Verificar integridad"}
        </button>
        <div aria-live="polite">
          {verification ? <Verification result={verification} /> : null}
          {verifyError ? <ErrorNotice>{verifyError}</ErrorNotice> : null}
        </div>
      </section>

      <FilterForm<typeof EMPTY> initial={EMPTY} onApply={setFilter}>
        {(draft, set) => (
          <>
            <TextField label="Evento" name="event_type" value={draft.event_type} onChange={set("event_type")} hint="Por ejemplo data.access o consent.revoked." />
            <ThirdPartySelect value={draft.third_party_id} onChange={set("third_party_id")} />
            <TextField label="Consentimiento" name="consent_id" value={draft.consent_id} onChange={set("consent_id")} />
            <TextField label="Consumidor (identificador)" name="subject_id" value={draft.subject_id} onChange={set("subject_id")} />
          </>
        )}
      </FilterForm>
      {list.error ? <ErrorNotice>{list.error}</ErrorNotice> : null}
      {list.loading && list.items.length === 0 ? <Loading /> : null}
      {!list.loading && !list.error && list.items.length === 0 ? <p role="status">No hay registros con estos filtros.</p> : null}
      {list.items.length > 0 ? (
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Registros de acceso">
          <table>
            <caption>Registros en orden de secuencia</caption>
            <thead>
              <tr>
                <th scope="col">Secuencia</th>
                <th scope="col">Fecha</th>
                <th scope="col">Evento</th>
                <th scope="col">Resultado</th>
                <th scope="col">Tercero</th>
                <th scope="col">Consentimiento</th>
                <th scope="col">Recurso o motivo</th>
                <th scope="col">Hash</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((entry) => (
                <tr key={entry.sequence}>
                  <td className="num">{entry.sequence}</td>
                  <td>{formatDateTime(entry.occurred_at)}</td>
                  <td><code>{entry.event_type}</code></td>
                  <td>{entry.outcome === "allowed" ? "Permitido" : "Rechazado"}</td>
                  <td>{name(entry.third_party_id)}</td>
                  <td>{entry.consent_id ? <code title={entry.consent_id}>{shortId(entry.consent_id)}</code> : ""}</td>
                  <td>{[entry.resource, entry.reason].filter(Boolean).join(" · ")}</td>
                  <td><code className="hash" title={entry.hash}>{shortId(entry.hash, 12)}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <LoadMore hasMore={list.hasMore} loading={list.loading} onClick={() => void list.loadMore()} />
    </>
  );
}

import { useState } from "react";
import { SelectField, TextField } from "../../components/Field";
import { ErrorNotice, Loading, StatusBadge } from "../../components/Notice";
import { formatDateTime, shortId } from "../../lib/format";
import { PORTABILITY_STATUS_LABELS, portabilityStatusLabel } from "../../lib/labels";
import { Link } from "../../router";
import { useAdmin, useThirdPartyName } from "./context";
import { FilterForm, LoadMore, toQuery } from "./FilterForm";
import { ThirdPartySelect } from "./ThirdPartySelect";
import { usePaged } from "./usePaged";

const EMPTY = { status: "", third_party_id: "", consent_id: "", subject_id: "" };

export function PortabilityPage() {
  const { api } = useAdmin();
  const name = useThirdPartyName();
  const [filter, setFilter] = useState(EMPTY);
  const list = usePaged((before) => api.listPortabilityRequests({ ...toQuery(filter), before }), (page) => page.next_before, JSON.stringify(filter));

  return (
    <>
      <h1>Solicitudes de portabilidad</h1>
      <p>Solicitudes de información de créditos de consumo para estudiar su traslado, con su resultado.</p>
      <FilterForm<typeof EMPTY> initial={EMPTY} onApply={setFilter}>
        {(draft, set) => (
          <>
            <SelectField
              label="Resultado"
              name="status"
              value={draft.status}
              onChange={set("status")}
              options={[{ value: "", label: "Todos" }, ...Object.entries(PORTABILITY_STATUS_LABELS).map(([value, label]) => ({ value, label }))]}
            />
            <ThirdPartySelect value={draft.third_party_id} onChange={set("third_party_id")} />
            <TextField label="Consentimiento" name="consent_id" value={draft.consent_id} onChange={set("consent_id")} />
            <TextField label="Consumidor (identificador)" name="subject_id" value={draft.subject_id} onChange={set("subject_id")} />
          </>
        )}
      </FilterForm>
      {list.error ? <ErrorNotice>{list.error}</ErrorNotice> : null}
      {list.loading && list.items.length === 0 ? <Loading /> : null}
      {!list.loading && !list.error && list.items.length === 0 ? <p role="status">No hay solicitudes con estos filtros.</p> : null}
      {list.items.length > 0 ? (
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Solicitudes de portabilidad">
          <table>
            <caption>Solicitudes, de la más reciente a la más antigua</caption>
            <thead>
              <tr>
                <th scope="col">Fecha</th>
                <th scope="col">Tercero</th>
                <th scope="col">Consentimiento</th>
                <th scope="col">Crédito</th>
                <th scope="col">Resultado</th>
                <th scope="col">Motivo</th>
                <th scope="col">Perfil</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((request) => (
                <tr key={request.portability_request_id}>
                  <td>{formatDateTime(request.requested_at)}</td>
                  <td>{name(request.third_party_id)}</td>
                  <td>
                    <Link to={`/admin/consentimientos/${request.consent_id}`}>
                      <code title={request.consent_id}>{shortId(request.consent_id)}</code>
                    </Link>
                  </td>
                  <td><code>{request.consumer_loan_id}</code></td>
                  <td>
                    <StatusBadge status={request.status} label={portabilityStatusLabel(request.status)} />
                  </td>
                  <td>{request.reason ?? ""}</td>
                  <td>{request.exchange_profile}</td>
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

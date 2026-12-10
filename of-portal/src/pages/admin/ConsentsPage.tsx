import { useState } from "react";
import { SelectField, TextField } from "../../components/Field";
import { ErrorNotice, Loading, StatusBadge } from "../../components/Notice";
import { formatDateTime } from "../../lib/format";
import { CONSENT_STATUS_LABELS, PURPOSE_LABELS, categoryLabel, consentStatusLabel, purposeLabel } from "../../lib/labels";
import { Link } from "../../router";
import { useAdmin, useThirdPartyName } from "./context";
import { FilterForm, LoadMore, toQuery } from "./FilterForm";
import { ThirdPartySelect } from "./ThirdPartySelect";
import { usePaged } from "./usePaged";

const EMPTY = { status: "", third_party_id: "", subject_id: "", purpose: "" };

export function ConsentsPage() {
  const { api } = useAdmin();
  const name = useThirdPartyName();
  const [filter, setFilter] = useState(EMPTY);
  const list = usePaged((before) => api.listConsents({ ...toQuery(filter), before }), (page) => page.next_before, JSON.stringify(filter));

  return (
    <>
      <h1>Consentimientos</h1>
      <FilterForm<typeof EMPTY> initial={EMPTY} onApply={setFilter}>
        {(draft, set) => (
          <>
            <SelectField
              label="Estado"
              name="status"
              value={draft.status}
              onChange={set("status")}
              options={[{ value: "", label: "Todos" }, ...Object.entries(CONSENT_STATUS_LABELS).map(([value, label]) => ({ value, label }))]}
            />
            <ThirdPartySelect value={draft.third_party_id} onChange={set("third_party_id")} />
            <TextField label="Consumidor (identificador)" name="subject_id" value={draft.subject_id} onChange={set("subject_id")} />
            <SelectField
              label="Propósito"
              name="purpose"
              value={draft.purpose}
              onChange={set("purpose")}
              options={[{ value: "", label: "Todos" }, ...Object.entries(PURPOSE_LABELS).map(([value, label]) => ({ value, label }))]}
            />
          </>
        )}
      </FilterForm>
      {list.error ? <ErrorNotice>{list.error}</ErrorNotice> : null}
      {list.loading && list.items.length === 0 ? <Loading /> : null}
      {!list.loading && !list.error && list.items.length === 0 ? <p role="status">No hay consentimientos con estos filtros.</p> : null}
      {list.items.length > 0 ? (
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Consentimientos">
          <table>
            <caption>Consentimientos, del más reciente al más antiguo</caption>
            <thead>
              <tr>
                <th scope="col">Consentimiento</th>
                <th scope="col">Estado</th>
                <th scope="col">Tercero</th>
                <th scope="col">Propósito</th>
                <th scope="col">Datos</th>
                <th scope="col">Vence</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((consent) => (
                <tr key={consent.consent_id}>
                  <th scope="row">
                    <Link to={`/admin/consentimientos/${consent.consent_id}`}>
                      <code>{consent.consent_id}</code>
                    </Link>
                  </th>
                  <td>
                    <StatusBadge status={consent.status} label={consentStatusLabel(consent.status)} />
                  </td>
                  <td>{name(consent.third_party_id)}</td>
                  <td>{purposeLabel(consent.purpose)}</td>
                  <td>{consent.data_categories.map(categoryLabel).join(", ")}</td>
                  <td>{formatDateTime(consent.expires_at)}</td>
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

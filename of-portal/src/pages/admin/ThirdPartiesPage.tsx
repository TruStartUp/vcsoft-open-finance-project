import { useEffect, useState } from "react";
import { describeError } from "../../api/http";
import type { ThirdParty, ThirdPartyStatus } from "../../api/types";
import { SelectField } from "../../components/Field";
import { ErrorNotice, Loading, StatusBadge } from "../../components/Notice";
import { formatDateTime } from "../../lib/format";
import { thirdPartyStatusLabel } from "../../lib/labels";
import { Link } from "../../router";
import { useAdmin } from "./context";

const FILTERS = [
  { value: "pending", label: "Pendientes" },
  { value: "enabled", label: "Habilitados" },
  { value: "suspended", label: "Suspendidos" },
  { value: "revoked", label: "Revocados" },
  { value: "", label: "Todos" },
];

export function ThirdPartiesPage() {
  const { api } = useAdmin();
  const [status, setStatus] = useState("pending");
  const [items, setItems] = useState<ThirdParty[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setItems(null);
    setError(null);
    api
      .listThirdParties((status || undefined) as ThirdPartyStatus | undefined)
      .then((page) => active && setItems(page.data))
      .catch((err: unknown) => active && setError(describeError(err)));
    return () => {
      active = false;
    };
  }, [api, status]);

  const caption = FILTERS.find((filter) => filter.value === status)?.label ?? "Terceros";
  return (
    <>
      <h1>Terceros</h1>
      <p>Valida las solicitudes pendientes y gestiona el ciclo de vida de cada tercero.</p>
      <div className="filters">
        <SelectField label="Estado" name="status" value={status} onChange={setStatus} options={FILTERS} />
      </div>
      {error ? <ErrorNotice>{error}</ErrorNotice> : null}
      {!items && !error ? <Loading /> : null}
      {items ? (
        items.length === 0 ? (
          <p role="status">No hay terceros en este estado.</p>
        ) : (
          <div className="table-wrap" tabIndex={0} role="region" aria-label={`Terceros: ${caption}`}>
            <table>
              <caption>
                {caption}: {items.length}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Razón social</th>
                  <th scope="col">NIT</th>
                  <th scope="col">Estado</th>
                  <th scope="col">Aplicaciones</th>
                  <th scope="col">Registrado</th>
                </tr>
              </thead>
              <tbody>
                {items.map((thirdParty) => (
                  <tr key={thirdParty.id}>
                    <th scope="row">
                      <Link to={`/admin/terceros/${thirdParty.id}`}>{thirdParty.legal_name}</Link>
                    </th>
                    <td>{thirdParty.tax_id}</td>
                    <td>
                      <StatusBadge status={thirdParty.status} label={thirdPartyStatusLabel(thirdParty.status)} />
                    </td>
                    <td className="num">{thirdParty.applications?.length ?? 0}</td>
                    <td>{formatDateTime(thirdParty.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : null}
    </>
  );
}

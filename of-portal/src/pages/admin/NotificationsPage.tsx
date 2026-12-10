import { useState } from "react";
import { describeError } from "../../api/http";
import { SelectField, TextField } from "../../components/Field";
import { ErrorNotice, Loading, StatusBadge, SuccessNotice } from "../../components/Notice";
import { formatDateTime, shortId } from "../../lib/format";
import { NOTIFICATION_STATUS_LABELS, consentStatusLabel, notificationStatusLabel } from "../../lib/labels";
import { Link } from "../../router";
import { useAdmin } from "./context";
import { FilterForm, LoadMore, toQuery } from "./FilterForm";
import { usePaged } from "./usePaged";

const EMPTY = { status: "", consent_id: "" };

export function NotificationsPage() {
  const { api } = useAdmin();
  const [filter, setFilter] = useState(EMPTY);
  const list = usePaged((before) => api.listNotifications({ ...toQuery(filter), before }), (page) => page.next_before, JSON.stringify(filter));
  const [retrying, setRetrying] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const retry = async (id: string) => {
    setRetrying(id);
    setMessage(null);
    try {
      const updated = await api.retryNotification(id);
      list.setItems((items) => items.map((item) => (item.notification_id === id ? updated : item)));
      setMessage({ kind: "success", text: "La notificación quedó en cola para un nuevo envío." });
    } catch (err) {
      setMessage({ kind: "error", text: describeError(err) });
    } finally {
      setRetrying(null);
    }
  };

  return (
    <>
      <h1>Notificaciones</h1>
      <p>
        Avisos firmados que el módulo envía a los terceros cuando un consentimiento se revoca, vence, se suspende o se
        reactiva. Las notificaciones fallidas se pueden reencolar; el reencolado queda en el registro de accesos.
      </p>
      <FilterForm<typeof EMPTY> initial={EMPTY} onApply={setFilter}>
        {(draft, set) => (
          <>
            <SelectField
              label="Entrega"
              name="status"
              value={draft.status}
              onChange={set("status")}
              options={[{ value: "", label: "Todas" }, ...Object.entries(NOTIFICATION_STATUS_LABELS).map(([value, label]) => ({ value, label }))]}
            />
            <TextField label="Consentimiento" name="consent_id" value={draft.consent_id} onChange={set("consent_id")} />
          </>
        )}
      </FilterForm>
      <div aria-live="polite">
        {message?.kind === "success" ? <SuccessNotice>{message.text}</SuccessNotice> : null}
        {message?.kind === "error" ? <ErrorNotice>{message.text}</ErrorNotice> : null}
      </div>
      {list.error ? <ErrorNotice>{list.error}</ErrorNotice> : null}
      {list.loading && list.items.length === 0 ? <Loading /> : null}
      {!list.loading && !list.error && list.items.length === 0 ? <p role="status">No hay notificaciones con estos filtros.</p> : null}
      {list.items.length > 0 ? (
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Notificaciones">
          <table>
            <caption>Notificaciones, de la más reciente a la más antigua</caption>
            <thead>
              <tr>
                <th scope="col">Fecha del cambio</th>
                <th scope="col">Consentimiento</th>
                <th scope="col">Nuevo estado</th>
                <th scope="col">Aplicación</th>
                <th scope="col">Entrega</th>
                <th scope="col">Intentos</th>
                <th scope="col">Último error</th>
                <th scope="col">Acción</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((notification) => (
                <tr key={notification.notification_id}>
                  <td>{formatDateTime(notification.occurred_at)}</td>
                  <td>
                    <Link to={`/admin/consentimientos/${notification.consent_id}`}>
                      <code title={notification.consent_id}>{shortId(notification.consent_id)}</code>
                    </Link>
                  </td>
                  <td>{consentStatusLabel(notification.consent_status)}</td>
                  <td><code>{notification.client_id}</code></td>
                  <td>
                    <StatusBadge status={notification.status} label={notificationStatusLabel(notification.status)} />
                  </td>
                  <td className="num">{notification.attempts}</td>
                  <td>{[notification.last_error, notification.last_response_status].filter((value) => value !== null && value !== "").join(" · ")}</td>
                  <td>
                    {notification.status === "failed" ? (
                      <button
                        type="button"
                        className="secondary small"
                        disabled={retrying === notification.notification_id}
                        onClick={() => void retry(notification.notification_id)}
                        aria-label={`Reencolar la notificación ${notification.notification_id}`}
                      >
                        Reencolar
                      </button>
                    ) : null}
                  </td>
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

import type { StatusChange } from "../../api/types";
import { formatDateTime } from "../../lib/format";

export function HistoryTable({ history, statusLabel, caption }: { history: StatusChange[]; statusLabel(code: string | null): string; caption: string }) {
  return (
    <div className="table-wrap" tabIndex={0} role="region" aria-label={caption}>
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Fecha</th>
            <th scope="col">De</th>
            <th scope="col">A</th>
            <th scope="col">Motivo</th>
            <th scope="col">Actor</th>
          </tr>
        </thead>
        <tbody>
          {history.map((change, index) => (
            <tr key={`${change.occurred_at}-${index}`}>
              <td>{formatDateTime(change.occurred_at)}</td>
              <td>{change.from ? statusLabel(change.from) : "Inicio"}</td>
              <td>{statusLabel(change.to)}</td>
              <td>{change.reason ?? ""}</td>
              <td><code>{change.actor}</code></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

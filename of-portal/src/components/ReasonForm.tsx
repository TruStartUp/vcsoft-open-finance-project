import { useEffect, useId, useRef, useState, type FormEvent } from "react";

interface Props {
  title: string;
  confirmLabel: string;
  reasonRequired: boolean;
  danger?: boolean;
  busy?: boolean;
  onConfirm(reason: string): void;
  onCancel(): void;
}

export function ReasonForm({ title, confirmLabel, reasonRequired, danger, busy, onConfirm, onCancel }: Props) {
  const id = useId();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => heading.current?.focus(), []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = reason.trim();
    if (reasonRequired && trimmed.length < 3) {
      setError("Escribe el motivo (entre 3 y 500 caracteres).");
      return;
    }
    if (trimmed.length > 500) {
      setError("El motivo admite como máximo 500 caracteres.");
      return;
    }
    onConfirm(trimmed);
  };

  return (
    <form className="confirm" onSubmit={submit} noValidate aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} ref={heading} tabIndex={-1}>
        {title}
      </h3>
      <div className="field">
        <label htmlFor={`${id}-reason`}>
          Motivo
          {reasonRequired ? <span className="required"> (obligatorio)</span> : <span className="required"> (opcional)</span>}
        </label>
        <textarea
          id={`${id}-reason`}
          rows={3}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        {error ? (
          <p id={`${id}-error`} className="field-error">
            {error}
          </p>
        ) : null}
      </div>
      <div className="button-row">
        <button type="submit" className={danger ? "danger" : undefined} disabled={busy}>
          {confirmLabel}
        </button>
        <button type="button" className="secondary" onClick={onCancel} disabled={busy}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

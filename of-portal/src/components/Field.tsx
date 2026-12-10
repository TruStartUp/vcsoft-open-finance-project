import { useId, type ReactNode } from "react";

interface BaseProps {
  label: string;
  name: string;
  value: string;
  onChange(value: string): void;
  error?: string | undefined;
  hint?: ReactNode;
  required?: boolean;
}

function describedBy(hintId: string, errorId: string, hint: unknown, error: unknown): string | undefined {
  return [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
}

export function TextField(props: BaseProps & { type?: "text" | "email" | "url" | "password"; autoComplete?: string; inputMode?: "text" | "numeric" | "email" | "url" }) {
  const id = useId();
  const { label, name, value, onChange, error, hint, required, type = "text", autoComplete, inputMode } = props;
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {required ? <span className="required"> (obligatorio)</span> : null}
      </label>
      {hint ? <p id={`${id}-hint`} className="hint">{hint}</p> : null}
      <input
        id={id}
        name={name}
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(`${id}-hint`, `${id}-error`, hint, error)}
        {...(autoComplete ? { autoComplete } : {})}
        {...(inputMode ? { inputMode } : {})}
      />
      {error ? <p id={`${id}-error`} className="field-error">{error}</p> : null}
    </div>
  );
}

export function TextArea(props: BaseProps & { rows?: number; monospace?: boolean }) {
  const id = useId();
  const { label, name, value, onChange, error, hint, required, rows = 4, monospace } = props;
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {required ? <span className="required"> (obligatorio)</span> : null}
      </label>
      {hint ? <p id={`${id}-hint`} className="hint">{hint}</p> : null}
      <textarea
        id={id}
        name={name}
        rows={rows}
        value={value}
        className={monospace ? "mono" : undefined}
        spellCheck={monospace ? false : undefined}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(`${id}-hint`, `${id}-error`, hint, error)}
      />
      {error ? <p id={`${id}-error`} className="field-error">{error}</p> : null}
    </div>
  );
}

export function SelectField(props: BaseProps & { options: { value: string; label: string }[] }) {
  const id = useId();
  const { label, name, value, onChange, options, hint } = props;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint ? <p id={`${id}-hint`} className="hint">{hint}</p> : null}
      <select id={id} name={name} value={value} onChange={(event) => onChange(event.target.value)} aria-describedby={hint ? `${id}-hint` : undefined}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

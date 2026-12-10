import { useId, useState } from "react";

export function CodeBlock({ code, label }: { code: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const id = useId();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  return (
    <figure className="code">
      <figcaption id={id}>
        <span>{label}</span>
        <button type="button" className="link-button" onClick={copy} aria-describedby={id}>
          Copiar
        </button>
        <span className="visually-hidden" aria-live="polite">
          {copied ? "Copiado" : ""}
        </span>
      </figcaption>
      <pre tabIndex={0} aria-labelledby={id}>
        <code>{code}</code>
      </pre>
    </figure>
  );
}

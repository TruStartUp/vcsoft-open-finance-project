import { useState, type FormEvent, type ReactNode } from "react";

export function FilterForm<T extends Record<string, string>>({
  initial,
  onApply,
  children,
}: {
  initial: T;
  onApply(filter: T): void;
  children(draft: T, set: (key: keyof T) => (value: string) => void): ReactNode;
}) {
  const [draft, setDraft] = useState<T>(initial);
  const set = (key: keyof T) => (value: string) => setDraft((current) => ({ ...current, [key]: value }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onApply(Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, value.trim()])) as T);
  };
  const clear = () => {
    setDraft(initial);
    onApply(initial);
  };
  return (
    <form className="filters" onSubmit={submit} role="search" aria-label="Filtros">
      {children(draft, set)}
      <div className="button-row">
        <button type="submit">Filtrar</button>
        <button type="button" className="secondary" onClick={clear}>
          Limpiar
        </button>
      </div>
    </form>
  );
}

export function toQuery(filter: Record<string, string>): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(filter).map(([key, value]) => [key, value || undefined]));
}

export function LoadMore({ hasMore, loading, onClick }: { hasMore: boolean; loading: boolean; onClick(): void }) {
  if (!hasMore) return null;
  return (
    <p>
      <button type="button" className="secondary" onClick={onClick} disabled={loading}>
        {loading ? "Cargando…" : "Cargar más"}
      </button>
    </p>
  );
}

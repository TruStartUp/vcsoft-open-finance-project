const dateTime = new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeStyle: "short" });

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : dateTime.format(date);
}

export function shortId(value: string | null | undefined, length = 8): string {
  if (!value) return "";
  return value.length > length + 1 ? `${value.slice(0, length)}…` : value;
}

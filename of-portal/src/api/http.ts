export interface ApiErrorBody {
  error?: string;
  error_description?: string;
  details?: unknown;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly description: string,
    readonly details?: unknown,
    readonly retryAfterSeconds?: number,
  ) {
    super(`${status} ${code}: ${description}`);
    this.name = "ApiError";
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  query?: Record<string, string | undefined>;
  signal?: AbortSignal;
}

export function buildUrl(baseUrl: string, path: string, query: Record<string, string | undefined> = {}): string {
  const url = new URL(`${baseUrl}${path}`);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") url.searchParams.set(key, value);
  }
  return url.href;
}

function retryAfter(response: Response, body: ApiErrorBody): number | undefined {
  const fromDetails = (body.details as { retry_after_seconds?: unknown } | undefined)?.retry_after_seconds;
  if (typeof fromDetails === "number") return fromDetails;
  const header = Number(response.headers.get("retry-after"));
  return Number.isFinite(header) && header > 0 ? header : undefined;
}

export async function requestJson<T>(baseUrl: string, path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json", ...options.headers };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(buildUrl(baseUrl, path, options.query), {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers,
      credentials: "omit",
      cache: "no-store",
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    if ((error as { name?: string }).name === "AbortError") throw error;
    throw new ApiError(0, "network_error", "No fue posible conectar con la API.");
  }
  const text = await response.text();
  let body: unknown = undefined;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
  }
  if (!response.ok) {
    const error = (body ?? {}) as ApiErrorBody;
    throw new ApiError(
      response.status,
      typeof error.error === "string" ? error.error : `http_${response.status}`,
      typeof error.error_description === "string" ? error.error_description : response.statusText,
      error.details,
      retryAfter(response, error),
    );
  }
  return body as T;
}

export function describeError(error: unknown): string {
  if (!(error instanceof ApiError)) return "Ocurrió un error inesperado.";
  if (error.status === 0) return "No fue posible conectar con la API. Revisa que esté disponible y que permita el origen del portal.";
  if (error.status === 429) {
    const minutes = error.retryAfterSeconds ? Math.max(1, Math.ceil(error.retryAfterSeconds / 60)) : undefined;
    return minutes
      ? `Se superó el límite de solicitudes desde esta conexión. Intenta de nuevo en ${minutes} ${minutes === 1 ? "minuto" : "minutos"}.`
      : "Se superó el límite de solicitudes desde esta conexión. Intenta de nuevo más tarde.";
  }
  if (error.status >= 500) return "La API no pudo completar la operación. Intenta de nuevo más tarde.";
  return `${error.description} (${error.code})`;
}

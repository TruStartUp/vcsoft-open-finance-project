import { createContext, useContext } from "react";

export interface PortalConfig {
  apiBaseUrl: string;
}

export class PortalConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PortalConfigError";
  }
}

export function normalizeApiBaseUrl(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new PortalConfigError("apiBaseUrl is not set");
  }
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new PortalConfigError("apiBaseUrl must be an absolute http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new PortalConfigError("apiBaseUrl must be an absolute http(s) URL");
  }
  return url.href.replace(/\/+$/, "");
}

export async function loadPortalConfig(
  fetchImpl: typeof fetch = fetch,
  fallback: string | undefined = import.meta.env.VITE_API_BASE_URL,
): Promise<PortalConfig> {
  let runtime: unknown;
  try {
    const response = await fetchImpl("/config.json", { cache: "no-store" });
    const type = response.headers.get("content-type") ?? "";
    if (response.ok && type.includes("json")) runtime = ((await response.json()) as { apiBaseUrl?: unknown }).apiBaseUrl;
  } catch {
    runtime = undefined;
  }
  return { apiBaseUrl: normalizeApiBaseUrl(runtime ?? fallback) };
}

export const ConfigContext = createContext<PortalConfig | null>(null);

export function useConfig(): PortalConfig {
  const config = useContext(ConfigContext);
  if (!config) throw new Error("useConfig must be used inside ConfigContext");
  return config;
}

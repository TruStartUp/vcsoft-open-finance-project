import type { RegistrationInput } from "../api/types";
import { nitProblem } from "./nit";

export type KeyMode = "jwks" | "jwks_uri";
export const GRANT_TYPES = ["authorization_code", "refresh_token", "client_credentials"] as const;
export type GrantType = (typeof GRANT_TYPES)[number];

export interface RegistrationForm {
  legalName: string;
  taxId: string;
  contactEmail: string;
  clientName: string;
  redirectUris: string;
  grantTypes: GrantType[];
  keyMode: KeyMode;
  jwks: string;
  jwksUri: string;
  notificationUri: string;
}

export type FieldName = "legalName" | "taxId" | "contactEmail" | "clientName" | "redirectUris" | "grantTypes" | "jwks" | "jwksUri" | "notificationUri";
export type FieldErrors = Partial<Record<FieldName, string>>;

export const EMPTY_FORM: RegistrationForm = {
  legalName: "",
  taxId: "",
  contactEmail: "",
  clientName: "",
  redirectUris: "",
  grantTypes: [...GRANT_TYPES],
  keyMode: "jwks",
  jwks: "",
  jwksUri: "",
  notificationUri: "",
};

const PRIVATE_MEMBERS = ["d", "p", "q", "dp", "dq", "qi", "oth", "k"];
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

const isHttpsUrl = (value: string) => parseUrl(value)?.protocol === "https:";

function lines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function parseJwks(raw: string): { keys: Record<string, unknown>[] } | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "El JWKS no es un JSON válido.";
  }
  const keys = (parsed as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(keys) || keys.length === 0) return "El JWKS debe tener la forma {\"keys\": [...]} con al menos una llave.";
  if (keys.length > 10) return "El JWKS admite como máximo 10 llaves.";
  for (const key of keys as Record<string, unknown>[]) {
    if (!key || typeof key !== "object" || !["EC", "RSA", "OKP"].includes(String(key.kty))) return "Cada llave debe tener kty EC, RSA u OKP.";
    if (PRIVATE_MEMBERS.some((member) => member in key)) return "El JWKS contiene material privado. Publica solo las llaves públicas.";
    if (key.use !== undefined && key.use !== "sig") return "Las llaves deben ser de firma (use \"sig\").";
  }
  return { keys: keys as Record<string, unknown>[] };
}

export function validateRegistration(form: RegistrationForm): { errors: FieldErrors; input?: RegistrationInput } {
  const errors: FieldErrors = {};
  const legalName = form.legalName.trim();
  if (legalName.length < 3 || legalName.length > 200) errors.legalName = "Escribe la razón social (entre 3 y 200 caracteres).";
  const nit = nitProblem(form.taxId);
  if (nit) errors.taxId = nit;
  const email = form.contactEmail.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.contactEmail = "Escribe un correo electrónico válido.";
  const clientName = form.clientName.trim();
  if (clientName.length < 3 || clientName.length > 120) errors.clientName = "Escribe el nombre de la aplicación (entre 3 y 120 caracteres).";

  const grantTypes = GRANT_TYPES.filter((grant) => form.grantTypes.includes(grant));
  if (grantTypes.length === 0) errors.grantTypes = "Elige al menos un tipo de concesión.";
  else if (grantTypes.includes("refresh_token") && !grantTypes.includes("authorization_code")) {
    errors.grantTypes = "El token de refresco requiere el código de autorización.";
  }

  const redirectUris = lines(form.redirectUris);
  if (redirectUris.some((uri) => !isHttpsUrl(uri))) errors.redirectUris = "Cada URI de redirección debe ser una URL https absoluta.";
  else if (redirectUris.length > 10) errors.redirectUris = "Registra como máximo 10 URI de redirección.";
  else if (grantTypes.includes("authorization_code") && redirectUris.length === 0) {
    errors.redirectUris = "El código de autorización necesita al menos una URI de redirección.";
  }

  let jwks: { keys: Record<string, unknown>[] } | undefined;
  if (form.keyMode === "jwks") {
    const parsed = form.jwks.trim() === "" ? "Pega el JWKS público de tu aplicación." : parseJwks(form.jwks);
    if (typeof parsed === "string") errors.jwks = parsed;
    else jwks = parsed;
  } else if (!isHttpsUrl(form.jwksUri.trim())) {
    errors.jwksUri = "Escribe la URL https donde publicas tu JWKS.";
  }

  const notificationUri = form.notificationUri.trim();
  if (notificationUri) {
    const url = parseUrl(notificationUri);
    const allowed = url && !url.hash && (url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname)));
    if (!allowed) errors.notificationUri = "Escribe una URL https absoluta y sin fragmento.";
  }

  if (Object.keys(errors).length > 0) return { errors };
  return {
    errors,
    input: {
      legal_name: legalName,
      tax_id: form.taxId.trim(),
      contact_email: email,
      application: {
        client_name: clientName,
        redirect_uris: redirectUris,
        grant_types: grantTypes,
        ...(jwks ? { jwks } : { jwks_uri: form.jwksUri.trim() }),
        ...(notificationUri ? { notification_uri: notificationUri } : {}),
      },
    },
  };
}

export function fieldForApiPath(path: string): FieldName | undefined {
  if (path === "legal_name") return "legalName";
  if (path === "tax_id") return "taxId";
  if (path === "contact_email") return "contactEmail";
  if (path === "application.client_name") return "clientName";
  if (path.startsWith("application.redirect_uris")) return "redirectUris";
  if (path.startsWith("application.grant_types")) return "grantTypes";
  if (path.startsWith("application.jwks_uri")) return "jwksUri";
  if (path.startsWith("application.jwks")) return "jwks";
  if (path.startsWith("application.notification_uri")) return "notificationUri";
  return undefined;
}

export const FIELD_LABELS: Record<FieldName, string> = {
  legalName: "Razón social",
  taxId: "NIT",
  contactEmail: "Correo de contacto",
  clientName: "Nombre de la aplicación",
  redirectUris: "URI de redirección",
  grantTypes: "Tipos de concesión",
  jwks: "JWKS",
  jwksUri: "URI del JWKS",
  notificationUri: "URI de notificaciones",
};

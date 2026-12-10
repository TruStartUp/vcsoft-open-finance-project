export const OIDC_SCOPES = ["openid", "offline_access"] as const;
export const RESOURCE_SCOPES = ["customer_data", "consents", "applications"] as const;
export const CONSUMER_GRANT_SCOPES = ["customer_data", "consents"] as const;
export const CLIENT_ONLY_SCOPES = ["consents", "applications"] as const;
export const SUPPORTED_GRANT_TYPES = ["authorization_code", "refresh_token", "client_credentials"] as const;
export const DEFAULT_APPLICATION_SCOPE = [...OIDC_SCOPES, ...RESOURCE_SCOPES].join(" ");
export const CLIENT_AUTH_SIGNING_ALGS = ["PS256", "ES256"] as const;
export const DPOP_SIGNING_ALGS = ["ES256", "PS256"] as const;

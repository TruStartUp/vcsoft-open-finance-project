import Provider, { errors, type AccessToken, type Configuration, type KoaContextWithOIDC } from "oidc-provider";
import { ACCESS_EVENTS, type AccessLog } from "../audit/access-log.js";
import type { Config } from "../config.js";
import type { ConsentService } from "../consents/consent-service.js";
import type { CustomerDataSource } from "../data-source/index.js";
import type { Database } from "../db.js";
import { DEPENDENCY_RETRY_AFTER_SECONDS, unavailableDependency, type UnavailableDependency } from "../errors.js";
import type { Logger } from "../logger.js";
import { createAdapterFactory } from "./adapter.js";
import { CUSTOMER_DATA_ACCESS, createCustomerDataAccessValidator } from "./authorization-details.js";
import { CLIENT_AUTH_SIGNING_ALGS, CLIENT_ONLY_SCOPES, CONSUMER_GRANT_SCOPES, DPOP_SIGNING_ALGS, OIDC_SCOPES, RESOURCE_SCOPES } from "./constants.js";
import { escapeHtml } from "./html.js";

export interface OAuthProviderDeps {
  config: Config;
  db: Database;
  dataSource: CustomerDataSource;
  logger: Logger;
  consents: ConsentService;
  accessLog: AccessLog;
}

type ProviderContext = Parameters<Parameters<Provider["use"]>[0]>[0];

type GrantedDetail = { type?: string; consent_id?: string; datatypes?: string[]; expires_at?: string };

export const AUTHORIZATION_CODE_REPLAY = { actor: "system:authorization_server", reason: "authorization_code_replay" } as const;

export const REFRESH_TOKEN_REPLAY = { actor: "system:authorization_server", reason: "refresh_token_replay" } as const;

export const REFRESH_TOKEN_REVOKED = "refresh_token_revoked_by_third_party";

export const ACCESS_TOKEN_REVOKED = "access_token_revoked_by_third_party";

export const PROVIDER_ERROR_EVENTS = [
  "authorization.error",
  "pushed_authorization_request.error",
  "grant.error",
  "introspection.error",
  "revocation.error",
  "server_error",
] as const;

export function createOAuthProvider({ config, db, dataSource, logger, consents, accessLog }: OAuthProviderDeps): Provider {
  const secureCookies = config.publicBaseUrl.startsWith("https://");
  const cookieOptions = { signed: true, httpOnly: true, sameSite: "lax", secure: secureCookies } as const;

  const configuration: Configuration = {
    adapter: createAdapterFactory(db),
    clients: [],
    jwks: config.oidc.jwks as Configuration["jwks"],
    cookies: { keys: config.oidc.cookieKeys, long: cookieOptions, short: cookieOptions },
    async findAccount(_ctx, sub, token) {
      // The code is already spent at this point: a source outage here would turn the retry into a replay.
      if (token?.kind === "AuthorizationCode") return { accountId: sub, claims: async () => ({ sub }) };
      const customer = await dataSource.findCustomer(sub);
      if (!customer) return undefined;
      return { accountId: customer.id, claims: async () => ({ sub: customer.id }) };
    },
    clientAuthMethods: ["private_key_jwt"],
    clientDefaults: {
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "private_key_jwt",
      id_token_signed_response_alg: config.oidc.signingAlg,
    },
    responseTypes: ["code"],
    scopes: [...OIDC_SCOPES, ...RESOURCE_SCOPES],
    pkce: { required: () => true },
    revokeGrantPolicy: () => true,
    clientBasedCORS: () => false,
    expiresWithSession: () => false,
    conformIdTokenClaims: true,
    enabledJWA: {
      clientAuthSigningAlgValues: [...CLIENT_AUTH_SIGNING_ALGS],
      idTokenSigningAlgValues: [...CLIENT_AUTH_SIGNING_ALGS],
      requestObjectSigningAlgValues: [...CLIENT_AUTH_SIGNING_ALGS],
      introspectionSigningAlgValues: [...CLIENT_AUTH_SIGNING_ALGS],
      authorizationSigningAlgValues: [...CLIENT_AUTH_SIGNING_ALGS],
      userinfoSigningAlgValues: [...CLIENT_AUTH_SIGNING_ALGS],
      dPoPSigningAlgValues: [...DPOP_SIGNING_ALGS],
    },
    features: {
      devInteractions: { enabled: false },
      fapi: { enabled: true, profile: "2.0" },
      pushedAuthorizationRequests: { enabled: true, requirePushedAuthorizationRequests: true },
      dPoP: { enabled: true },
      clientCredentials: { enabled: true },
      introspection: {
        enabled: true,
        allowedPolicy: async (_ctx, client, token) =>
          token.clientId === client.clientId && (!("grantId" in token) || !token.grantId || (await consents.checkToken(token)).active),
      },
      revocation: {
        enabled: true,
        allowedPolicy: (_ctx, client, token) => {
          if (token.clientId !== client.clientId) throw new errors.InvalidRequest("client is not authorized to revoke the presented token");
          return true;
        },
      },
      userinfo: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      resourceIndicators: {
        enabled: true,
        defaultResource: () => config.apiAudience,
        useGrantedResource: () => true,
        getResourceServerInfo(ctx, resourceIndicator) {
          if (resourceIndicator !== config.apiAudience) throw new errors.InvalidTarget();
          const withoutConsumer = ctx.oidc.params?.grant_type === "client_credentials";
          return {
            scope: withoutConsumer ? CLIENT_ONLY_SCOPES.join(" ") : CONSUMER_GRANT_SCOPES.join(" "),
            audience: config.apiAudience,
            accessTokenTTL: config.ttl.accessToken,
            accessTokenFormat: "opaque",
          };
        },
      },
      richAuthorizationRequests: {
        enabled: true,
        types: { [CUSTOMER_DATA_ACCESS]: { validate: createCustomerDataAccessValidator(config.consentMaxValidityDays) } },
        authorizationDetailsForGrantSource: (ctx) => ctx.oidc.grant?.rar,
        async authorizationDetailsForAccessToken(ctx, token, source, grantType) {
          if (grantType === "client_credentials") {
            throw new errors.InvalidAuthorizationDetails("authorization_details require a consumer grant, not client_credentials");
          }
          const consumerToken = token as AccessToken;
          const check = await consents.checkToken(consumerToken);
          if (!check.active) {
            const detail = consentDetail(source?.rar);
            await accessLog.append({
              eventType: ACCESS_EVENTS.tokenDenied,
              outcome: "DENIED",
              clientId: token.clientId ?? null,
              thirdPartyId: token.clientId ? await consents.thirdPartyIdFor(token.clientId) : null,
              consentId: detail?.consent_id ?? null,
              subjectId: consumerToken.accountId ?? null,
              reason: check.reason,
              requestId: requestIdOf(ctx),
              details: { grant_type: String(grantType) },
            });
            throw new errors.InvalidGrant(`consent is not active (${check.reason})`);
          }
          return source?.rar;
        },
        authorizationDetailsForIntrospection: (_ctx, token) => token.rar,
      },
    },
    ttl: {
      AccessToken: config.ttl.accessToken,
      ClientCredentials: config.ttl.accessToken,
      IdToken: config.ttl.accessToken,
      AuthorizationCode: config.ttl.authorizationCode,
      RefreshToken: config.ttl.refreshToken,
      Interaction: config.ttl.interaction,
      Session: config.ttl.interaction,
      Grant: (_ctx, grant) => grantTtl(grant.rar as GrantedDetail[] | undefined, config.consentMaxValidityDays),
    },
    interactions: {
      url: (_ctx, interaction) => `/interaction/${interaction.uid}`,
    },
    async renderError(ctx, out) {
      ctx.type = "html";
      ctx.body = errorPage(String(out.error), String(out.error_description ?? ""));
    },
  };

  const provider = new Provider(config.issuer, configuration);
  provider.proxy = config.trustProxy;

  const serverErrors = new WeakMap<object, unknown>();
  provider.on("server_error", (ctx: KoaContextWithOIDC, err: unknown) => serverErrors.set(ctx, err));
  provider.use(async (ctx, next) => {
    try {
      await next();
    } catch (err) {
      const dependency = unavailableDependency(err);
      if (!dependency) throw err;
      logger.error({ err }, "authorization server dependency unavailable");
      answerUnavailable(ctx, dependency);
      return;
    }
    const dependency = ctx.status === 500 ? unavailableDependency(serverErrors.get(ctx)) : undefined;
    if (dependency) answerUnavailable(ctx, dependency);
  });

  const grantRevocations = new WeakMap<object, Promise<unknown>[]>();

  provider.on("grant.revoked", (ctx: KoaContextWithOIDC, grantId: string) => {
    const termination = grantTermination(ctx);
    if (!termination) return;
    const work = consents
      .revokeForGrant(grantId, { ...termination, requestId: requestIdOf(ctx) ?? undefined })
      .catch((err: unknown) => logger.error({ err, grantId, reason: termination.reason }, "could not revoke the consent of a revoked grant"));
    grantRevocations.set(ctx, [...(grantRevocations.get(ctx) ?? []), work]);
  });

  provider.use(async (koaCtx, next) => {
    await next();
    await Promise.all(grantRevocations.get(koaCtx) ?? []);
    const ctx = koaCtx as KoaContextWithOIDC;
    if (ctx.oidc?.route !== "token" || ctx.status !== 200) return;
    const token = ctx.oidc.entities.AccessToken ?? ctx.oidc.entities.ClientCredentials;
    if (!token?.clientId) return;
    const detail = consentDetail(token.rar);
    await accessLog.append({
      eventType: ACCESS_EVENTS.tokenIssued,
      outcome: "ALLOWED",
      clientId: token.clientId,
      thirdPartyId: await consents.thirdPartyIdFor(token.clientId),
      consentId: detail?.consent_id ?? null,
      subjectId: ctx.oidc.entities.AccessToken?.accountId ?? null,
      dataCategories: detail?.datatypes ?? [],
      requestId: requestIdOf(ctx),
      details: { grant_type: String(ctx.oidc.params?.grant_type), scope: token.scope ?? null, token_type: String(token.tokenType) },
    });
  });

  for (const event of PROVIDER_ERROR_EVENTS) {
    provider.on(event as "server_error", (ctx: KoaContextWithOIDC, err: Error & { error?: string; error_detail?: string }) => {
      const entry = {
        event,
        error: err.error,
        detail: err.error_detail,
        clientId: ctx.oidc?.client?.clientId ?? ctx.oidc?.params?.client_id,
      };
      if (event === "server_error") logger.error({ ...entry, err }, "authorization server error");
      else logger.warn(entry, "authorization server rejected a request");
    });
  }

  return provider;
}

function answerUnavailable(ctx: ProviderContext, dependency: UnavailableDependency): void {
  ctx.status = 503;
  ctx.set({ "Retry-After": String(DEPENDENCY_RETRY_AFTER_SECONDS), "Cache-Control": "no-store" });
  ctx.body = ctx.response.is("html") ? errorPage("temporarily_unavailable", dependency.description) : { error: "temporarily_unavailable", error_description: dependency.description };
}

function errorPage(error: string, description: string): string {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Error</title></head><body><h1>${escapeHtml(error)}</h1><p>${escapeHtml(description)}</p></body></html>`;
}

function grantTermination(ctx: KoaContextWithOIDC): { actor: string; reason: string } | undefined {
  const oidc = ctx.oidc;
  if (oidc?.route === "token" && oidc.params?.grant_type === "authorization_code") return AUTHORIZATION_CODE_REPLAY;
  if (oidc?.route === "token" && oidc.params?.grant_type === "refresh_token") return REFRESH_TOKEN_REPLAY;
  if (oidc?.route === "revocation" && oidc.client) {
    const actor = `third_party:${oidc.client.clientId}`;
    if (oidc.entities.RefreshToken) return { actor, reason: REFRESH_TOKEN_REVOKED };
    if (oidc.entities.AccessToken) return { actor, reason: ACCESS_TOKEN_REVOKED };
  }
  return undefined;
}

function consentDetail(rar: unknown): GrantedDetail | undefined {
  return Array.isArray(rar) ? (rar as GrantedDetail[]).find((detail) => detail.type === CUSTOMER_DATA_ACCESS) : undefined;
}

function requestIdOf(ctx: KoaContextWithOIDC): string | null {
  const id = (ctx.req as { id?: unknown }).id;
  return id === undefined ? null : String(id);
}

function grantTtl(rar: GrantedDetail[] | undefined, maxValidityDays: number): number {
  const ceiling = maxValidityDays * 86_400;
  const ends = (rar ?? []).map((detail) => Date.parse(String(detail.expires_at))).filter(Number.isFinite);
  if (ends.length === 0) return ceiling;
  const remaining = Math.ceil((Math.max(...ends) - Date.now()) / 1000);
  return Math.min(Math.max(remaining, 1), ceiling);
}

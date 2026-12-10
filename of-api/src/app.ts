import { randomUUID } from "node:crypto";
import express, { Router, type Express } from "express";
import type Provider from "oidc-provider";
import { pinoHttp } from "pino-http";
import { createApiDocsRouter } from "./api-docs.js";
import { AccessLog } from "./audit/access-log.js";
import { AccessLogCheckpoints } from "./audit/checkpoint.js";
import type { Config } from "./config.js";
import { ConsentService } from "./consents/consent-service.js";
import { createConsentAdminRouter, createThirdPartyConsentRouter } from "./consents/routes.js";
import { createConsumerAuthenticator } from "./consumer/authenticator.js";
import { createConsumerPanelRouter } from "./consumer/panel.js";
import { ConsumerSessions, CsrfTokens } from "./consumer/web-security.js";
import { DataAccessGuard } from "./data-api/access-guard.js";
import { createPortabilityAdminRouter } from "./data-api/admin-routes.js";
import { PortabilityService } from "./data-api/portability-service.js";
import { ProductDataService } from "./data-api/product-data-service.js";
import { createDataApiRouter } from "./data-api/routes.js";
import { ValidatedCustomerDataSource, type CustomerDataSource } from "./data-source/index.js";
import type { Database } from "./db.js";
import { errorHandler, notFoundHandler } from "./errors.js";
import { profileId, resolveExchangeProfile, type ExchangeProfile } from "./exchange/profile.js";
import { createHealthRouter } from "./health.js";
import { cors } from "./http/cors.js";
import { RateLimiter } from "./http/rate-limit.js";
import { requestWithoutClientAddress, type Logger } from "./logger.js";
import { ConsentNotificationDispatcher } from "./notifications/dispatcher.js";
import { createConsentNotificationOutbox } from "./notifications/outbox.js";
import { createNotificationAdminRouter, createNotificationKeysRouter } from "./notifications/routes.js";
import { NotificationSigner } from "./notifications/signer.js";
import type { Resolver } from "./notifications/target-policy.js";
import { createInteractionRouter } from "./oauth/interactions.js";
import { createOAuthProvider } from "./oauth/provider.js";
import { requireDpopAccessToken } from "./oauth/resource-auth.js";
import { requireAdminToken } from "./registry/admin-auth.js";
import { createOwnApplicationRouter } from "./registry/application-routes.js";
import { createAdminRouter, createRegistryRouter } from "./registry/routes.js";
import { ThirdPartyService } from "./registry/third-party-service.js";
import { createSandboxRouter } from "./sandbox.js";

export interface AppDeps {
  config: Config;
  db: Database;
  dataSource: CustomerDataSource;
  logger: Logger;
  exchangeProfiles?: readonly ExchangeProfile[];
  resolve?: Resolver;
}

export interface Application {
  app: Express;
  provider: Provider;
  thirdParties: ThirdPartyService;
  consents: ConsentService;
  accessLog: AccessLog;
  checkpoints: AccessLogCheckpoints;
  profile: ExchangeProfile;
  notifications: ConsentNotificationDispatcher;
  notificationSigner: NotificationSigner;
  rateLimiter: RateLimiter;
}

const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

export function createApplication(deps: AppDeps): Application {
  const { config, db, logger } = deps;
  const dataSource = new ValidatedCustomerDataSource(deps.dataSource);
  const profile = resolveExchangeProfile(config.exchangeProfile, deps.exchangeProfiles);
  const accessLog = new AccessLog(db, config.accessLog.keys);
  const checkpoints = new AccessLogCheckpoints(accessLog, config.accessLog.checkpointJwks, config.publicBaseUrl);
  const consents = new ConsentService(db, accessLog, () => new Date(), createConsentNotificationOutbox());
  const provider = createOAuthProvider({ ...deps, dataSource, consents, accessLog });
  const thirdParties = new ThirdPartyService(
    db,
    accessLog,
    (metadata) => provider.Client.validate(metadata),
    (change) => consents.applyThirdPartyStatus(change),
  );
  const authenticator = createConsumerAuthenticator(dataSource);
  const csrf = new CsrfTokens(config.oidc.cookieKeys);
  const sessions = new ConsumerSessions(config.oidc.cookieKeys, config.ttl.consumerSession, config.publicBaseUrl.startsWith("https://"));
  const resourceAuth = { provider, db, publicBaseUrl: config.publicBaseUrl, audience: config.apiAudience };
  const consentsAuth = requireDpopAccessToken({ ...resourceAuth, scope: "consents" });
  const customerDataAuth = requireDpopAccessToken({ ...resourceAuth, scope: "customer_data" });
  const applicationsAuth = requireDpopAccessToken({ ...resourceAuth, scope: "applications" });
  const registryOptions = { allowedHosts: config.notifications.allowedHosts, allowPrivateTargets: config.notifications.allowPrivateTargets };
  const rateLimiter = new RateLimiter({ db, keySecret: config.oidc.cookieKeys[0]! });
  const loginRateLimit = rateLimiter.middleware("consumer-login", config.rateLimits.consumerLogin);
  const portalCors = cors(config.corsAllowedOrigins);
  const guard = new DataAccessGuard(consents, accessLog);
  const products = new ProductDataService(guard, dataSource);
  const portability = new PortabilityService(db, guard, dataSource, profileId(profile));
  const notificationSigner = new NotificationSigner(config.notifications.jwks, config.publicBaseUrl);
  const notifications = new ConsentNotificationDispatcher({
    db,
    accessLog,
    signer: notificationSigner,
    profile,
    eventNamespace: `${config.publicBaseUrl}/open-finance/events`,
    settings: config.notifications,
    logger,
    ...(deps.resolve ? { resolve: deps.resolve } : {}),
  });

  const admin = Router();
  admin.use(portalCors);
  admin.use(requireAdminToken(config.adminTokenSha256));
  admin.use(createAdminRouter(thirdParties, registryOptions));
  admin.use(createConsentAdminRouter(consents, accessLog, checkpoints));
  admin.use(createNotificationAdminRouter(db, accessLog));
  admin.use(createPortabilityAdminRouter(db));

  const registry = Router();
  registry.use(portalCors);
  registry.use(createRegistryRouter(thirdParties, registryOptions, rateLimiter.middleware("registration", config.rateLimits.registration)));

  const sandbox = Router();
  sandbox.use(portalCors);
  sandbox.use(createSandboxRouter(deps.dataSource));

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy);
  app.use(
    pinoHttp({
      logger,
      serializers: { req: requestWithoutClientAddress(config.oidc.cookieKeys[0]!) },
      genReqId(req, res) {
        const incoming = req.headers["x-request-id"];
        const id = typeof incoming === "string" && REQUEST_ID.test(incoming) ? incoming : randomUUID();
        res.setHeader("X-Request-Id", id);
        return id;
      },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info"),
    }),
  );
  app.use((_req, res, next) => {
    res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY" });
    next();
  });

  app.use("/health", createHealthRouter(db, dataSource));
  app.use("/api", createApiDocsRouter());
  app.use("/registry", registry);
  app.use("/sandbox", sandbox);
  app.use("/admin", admin);
  app.use("/interaction", createInteractionRouter({
    provider,
    db,
    consents,
    authenticator,
    csrf,
    apiAudience: config.apiAudience,
    termsVersion: config.consentTermsVersion,
    loginRateLimit,
  }));
  app.use("/consumer", createConsumerPanelRouter({ consents, authenticator, sessions, csrf, loginRateLimit }));
  app.use("/open-finance/notifications", createNotificationKeysRouter(notificationSigner));
  app.use("/open-finance/consents", createThirdPartyConsentRouter(consents, consentsAuth, profile));
  app.use("/open-finance/application", createOwnApplicationRouter(thirdParties, applicationsAuth, registryOptions));
  app.use("/open-finance", createDataApiRouter({ products, portability, profile, authenticate: customerDataAuth }));
  app.use("/oauth", provider.callback());
  app.use(notFoundHandler);
  app.use(errorHandler);

  return { app, provider, thirdParties, consents, accessLog, checkpoints, profile, notifications, notificationSigner, rateLimiter };
}

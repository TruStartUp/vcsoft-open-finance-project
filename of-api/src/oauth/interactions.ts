import express, { Router, type Request, type RequestHandler, type Response } from "express";
import type Provider from "oidc-provider";
import type { ConsentDecisionInput, ConsentService } from "../consents/consent-service.js";
import type { ConsumerAuthenticator } from "../consumer/authenticator.js";
import { consumerHtmlErrors } from "../consumer/html-errors.js";
import { presentConsentRequest, renderConsentScreen } from "../consumer/views.js";
import type { CsrfTokens } from "../consumer/web-security.js";
import { isDatabaseUnavailable, withTransaction, type Database } from "../db.js";
import { AppError } from "../errors.js";
import { CUSTOMER_DATA_ACCESS, type CustomerDataAccessDetail } from "./authorization-details.js";
import { CONSUMER_GRANT_SCOPES } from "./constants.js";
import { sendPage } from "./html.js";

export interface InteractionDeps {
  provider: Provider;
  db: Database;
  consents: ConsentService;
  authenticator: ConsumerAuthenticator;
  csrf: CsrfTokens;
  apiAudience: string;
  termsVersion: string;
  loginRateLimit: RequestHandler;
}

type InteractionDetails = Awaited<ReturnType<Provider["interactionDetails"]>>;
type PromptDetails = {
  missingOIDCClaims?: string[];
  missingResourceScopes?: Record<string, string[]>;
  rar?: Record<string, unknown>[];
};

const ACCESS_DENIED = { error: "access_denied", error_description: "The consumer did not authorize the request" };
const USER_AGENT_MAX = 512;

export function createInteractionRouter(deps: InteractionDeps): Router {
  const { provider, db, consents, authenticator, csrf } = deps;
  const router = Router();
  const form = express.urlencoded({ extended: false, limit: "10kb" });
  const binding = (uid: string) => `interaction:${uid}`;

  const load = async (req: Request, res: Response): Promise<InteractionDetails> => {
    let details: InteractionDetails;
    try {
      details = await provider.interactionDetails(req, res);
    } catch (error) {
      if (isDatabaseUnavailable(error)) throw error;
      throw new AppError("interaction_not_found", "The authorization session was not found or has expired");
    }
    if (details.uid !== req.params.uid) {
      throw new AppError("interaction_mismatch", "The authorization session does not match this page");
    }
    return details;
  };

  const loadForPost = async (req: Request, res: Response): Promise<InteractionDetails> => {
    csrf.assert(binding(String(req.params.uid)), req.body?.csrf_token);
    return load(req, res);
  };

  const decisionInput = async (req: Request, details: InteractionDetails, detail: CustomerDataAccessDetail): Promise<ConsentDecisionInput> => {
    const clientId = String(details.params.client_id);
    return {
      subjectId: String(details.session!.accountId),
      clientId,
      detail,
      requestedAt: new Date((details.iat ?? Math.floor(Date.now() / 1000)) * 1000),
      requestId: String(req.id),
      evidence: {
        channel: "MODULE_WEB",
        termsVersion: deps.termsVersion,
        presented: { ...presentConsentRequest(await consents.requester(clientId), detail, deps.termsVersion) },
        sessionReference: details.uid,
        userAgent: req.get("user-agent")?.slice(0, USER_AGENT_MAX) ?? null,
        ipAddress: req.ip ?? null,
      },
    };
  };

  router.get("/:uid", async (req, res) => {
    const details = await load(req, res);
    const csrfToken = csrf.issue(binding(details.uid));
    if (details.prompt.name === "login") {
      sendPage(res, "Identificación", authenticator.renderLogin({ action: `/interaction/${encodeURIComponent(details.uid)}/login`, csrfToken }));
      return;
    }
    const detail = requestedDetail(details);
    if (!detail) {
      await provider.interactionFinished(
        req,
        res,
        { error: "invalid_request", error_description: `exactly one ${CUSTOMER_DATA_ACCESS} authorization detail is required` },
        { mergeWithLastSubmission: false },
      );
      return;
    }
    const presentation = presentConsentRequest(await consents.requester(String(details.params.client_id)), detail, deps.termsVersion);
    sendPage(res, "Autorización de acceso a tus datos", renderConsentScreen(presentation, { uid: details.uid, csrfToken }));
  });

  router.post("/:uid/login", deps.loginRateLimit, form, async (req, res) => {
    const details = await loadForPost(req, res);
    if (details.prompt.name !== "login") throw new AppError("interaction_step_invalid", "Login is not expected at this step");
    const subjectId = await authenticator.authenticate(req);
    if (!subjectId) {
      const action = `/interaction/${encodeURIComponent(details.uid)}/login`;
      const error = "No encontramos un cliente con ese documento.";
      sendPage(res, "Identificación", authenticator.renderLogin({ action, csrfToken: csrf.issue(binding(details.uid)), error }), 401);
      return;
    }
    await provider.interactionFinished(req, res, { login: { accountId: subjectId } }, { mergeWithLastSubmission: false });
  });

  router.post("/:uid/confirm", form, async (req, res) => {
    const details = await loadForPost(req, res);
    if (details.prompt.name !== "consent") throw new AppError("interaction_step_invalid", "Consent is not expected at this step");
    const accountId = details.session?.accountId;
    if (!accountId) throw new AppError("interaction_step_invalid", "The consumer is not authenticated");
    const detail = requestedDetail(details);
    if (!detail) throw new AppError("authorization_details_invalid", `Exactly one ${CUSTOMER_DATA_ACCESS} authorization detail is required`);
    const input = await decisionInput(req, details, detail);
    const returnTo = await withTransaction(db, async () => {
      let grantId = "";
      await consents.approve(input, async (consentId) => {
        const grant = new provider.Grant({ accountId, clientId: input.clientId });
        applyRequestedScopes(grant, details, deps.apiAudience);
        grant.addRar({ ...detail, consent_id: consentId });
        grantId = await grant.save();
        return grantId;
      });
      return provider.interactionResult(req, res, { consent: { grantId } }, { mergeWithLastSubmission: true });
    });
    res.redirect(303, returnTo);
  });

  router.post("/:uid/abort", form, async (req, res) => {
    const details = await loadForPost(req, res);
    const detail = requestedDetail(details);
    if (details.prompt.name !== "consent" || !details.session?.accountId || !detail) {
      await provider.interactionFinished(req, res, ACCESS_DENIED, { mergeWithLastSubmission: false });
      return;
    }
    const input = await decisionInput(req, details, detail);
    const returnTo = await withTransaction(db, async () => {
      await consents.reject(input);
      return provider.interactionResult(req, res, ACCESS_DENIED, { mergeWithLastSubmission: false });
    });
    res.redirect(303, returnTo);
  });

  router.use(consumerHtmlErrors);
  return router;
}

function requestedDetail(details: InteractionDetails): CustomerDataAccessDetail | null {
  const fromPrompt = (details.prompt.details as PromptDetails).rar;
  const raw = details.params.authorization_details;
  const requested = fromPrompt ?? (typeof raw === "string" ? (JSON.parse(raw) as Record<string, unknown>[]) : []);
  if (requested.length !== 1 || requested[0]!.type !== CUSTOMER_DATA_ACCESS) return null;
  return requested[0] as unknown as CustomerDataAccessDetail;
}

function applyRequestedScopes(grant: InstanceType<Provider["Grant"]>, details: InteractionDetails, apiAudience: string): void {
  const requested = String(details.params.scope ?? "").split(" ").filter(Boolean);
  const resourceScopes = requested.filter((scope) => (CONSUMER_GRANT_SCOPES as readonly string[]).includes(scope));
  const prompt = details.prompt.details as PromptDetails;
  if (requested.length > 0) grant.addOIDCScope(requested.join(" "));
  if (prompt.missingOIDCClaims) grant.addOIDCClaims(prompt.missingOIDCClaims);
  if (resourceScopes.length > 0) grant.addResourceScope(apiAudience, resourceScopes.join(" "));
  for (const [resource, scopes] of Object.entries(prompt.missingResourceScopes ?? {})) {
    grant.addResourceScope(resource, scopes.join(" "));
  }
}

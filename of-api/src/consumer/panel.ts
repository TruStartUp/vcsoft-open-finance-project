import express, { Router, type Request, type RequestHandler } from "express";
import { z } from "zod";
import type { ConsentService } from "../consents/consent-service.js";
import { AppError } from "../errors.js";
import { sendPage } from "../oauth/html.js";
import type { ConsumerAuthenticator } from "./authenticator.js";
import { consumerHtmlErrors } from "./html-errors.js";
import { renderPanel } from "./views.js";
import type { ConsumerSessions, CsrfTokens } from "./web-security.js";

export interface ConsumerPanelDeps {
  consents: ConsentService;
  authenticator: ConsumerAuthenticator;
  sessions: ConsumerSessions;
  csrf: CsrfTokens;
  loginRateLimit: RequestHandler;
  now?: () => Date;
}

const LOGIN_PATH = "/consumer/login";
const PANEL_PATH = "/consumer/authorizations";
const uuid = z.uuid();

export function createConsumerPanelRouter(deps: ConsumerPanelDeps): Router {
  const { consents, authenticator, sessions, csrf } = deps;
  const now = deps.now ?? (() => new Date());
  const router = Router();
  const form = express.urlencoded({ extended: false, limit: "10kb" });

  const requireSession = (req: Request) => {
    const session = sessions.read(req);
    if (!session) throw new AppError("consumer_session_required", "Sign in again to manage your authorizations", undefined, {});
    return session;
  };

  router.get("/", (_req, res) => {
    res.redirect(303, PANEL_PATH);
  });

  router.get("/login", (req, res) => {
    if (sessions.read(req)) {
      res.redirect(303, PANEL_PATH);
      return;
    }
    const csrfToken = csrf.issue(`panel-login:${sessions.loginNonce(req, res)}`);
    sendPage(res, "Identificación", authenticator.renderLogin({ action: LOGIN_PATH, csrfToken }));
  });

  router.post("/login", deps.loginRateLimit, form, async (req, res) => {
    const nonce = sessions.readLoginNonce(req);
    csrf.assert(nonce && `panel-login:${nonce}`, req.body?.csrf_token);
    const subjectId = await authenticator.authenticate(req);
    if (!subjectId) {
      const csrfToken = csrf.issue(`panel-login:${nonce}`);
      sendPage(res, "Identificación", authenticator.renderLogin({ action: LOGIN_PATH, csrfToken, error: "No encontramos un cliente con ese documento." }), 401);
      return;
    }
    sessions.start(res, subjectId);
    res.redirect(303, PANEL_PATH);
  });

  router.get("/authorizations", async (req, res) => {
    const session = sessions.read(req);
    if (!session) {
      res.redirect(303, LOGIN_PATH);
      return;
    }
    const notice = typeof req.query.resultado === "string" ? req.query.resultado : undefined;
    const list = await consents.listForSubject(session.subjectId);
    sendPage(res, "Mis autorizaciones", renderPanel(list, { csrfToken: csrf.issue(`panel:${session.sessionId}`), notice, now: now() }));
  });

  router.post("/authorizations/:id/revoke", form, async (req, res) => {
    const session = requireSession(req);
    csrf.assert(`panel:${session.sessionId}`, req.body?.csrf_token);
    const parsed = uuid.safeParse(req.params.id);
    if (!parsed.success) throw new AppError("consent_not_found", "Consent not found");
    try {
      await consents.revoke(parsed.data, { kind: "consumer", subjectId: session.subjectId }, { requestId: String(req.id) });
    } catch (error) {
      if (error instanceof AppError && error.code === "invalid_status_transition") {
        res.redirect(303, `${PANEL_PATH}?resultado=no-revocable`);
        return;
      }
      throw error;
    }
    res.redirect(303, `${PANEL_PATH}?resultado=revocada`);
  });

  router.post("/logout", form, (req, res) => {
    const session = requireSession(req);
    csrf.assert(`panel:${session.sessionId}`, req.body?.csrf_token);
    sessions.end(res);
    res.redirect(303, LOGIN_PATH);
  });

  router.use(consumerHtmlErrors);
  return router;
}

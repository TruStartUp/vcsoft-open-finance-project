import { ConsumerBrowser, expectPage, findForm } from "../src/browser-client.js";
import type { Ctx } from "./lib.js";

export interface PanelSession {
  browser: ConsumerBrowser;
  csrfToken: string;
}

/** Signs the consumer in to "Mis autorizaciones" and keeps the session cookie and its anti-forgery token. */
export async function openPanel(ctx: Ctx, document: { type: string; number: string }): Promise<PanelSession> {
  const browser = new ConsumerBrowser(ctx.cfg.apiUrl);
  const login = expectPage(await browser.open("/consumer/authorizations"));
  const panel = expectPage(await browser.submit(findForm(login.html, "Continuar"), { document_type: document.type, document_number: document.number }));
  if (panel.status !== 200 || !panel.url.endsWith("/consumer/authorizations")) throw new Error(`panel sign-in failed with ${panel.status}`);
  const csrfToken = /name="csrf_token" value="([^"]+)"/.exec(panel.html)?.[1];
  if (!csrfToken) throw new Error("the panel carries no anti-forgery token");
  return { browser, csrfToken };
}

/** Posts the panel's revoke form without following the redirect, so the answer marks when the revocation is confirmed. */
export async function panelRevoke(ctx: Ctx, session: PanelSession, consentId: string): Promise<{ status: number; location: string; startedAt: number; endedAt: number }> {
  const path = `/consumer/authorizations/${consentId}/revoke`;
  const startedAt = Date.now();
  const response = await fetch(`${ctx.cfg.apiUrl}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: ctx.cfg.apiUrl,
      cookie: session.browser.jar.header(path),
      accept: "text/html",
    },
    body: new URLSearchParams({ csrf_token: session.csrfToken }),
  });
  await response.arrayBuffer();
  return { status: response.status, location: response.headers.get("location") ?? "", startedAt, endedAt: Date.now() };
}

import { createHash } from "node:crypto";
import type { RequestHandler } from "express";
import { EmbeddedJWK, calculateJwkThumbprint, jwtVerify, type JWTPayload } from "jose";
import type Provider from "oidc-provider";
import type { Database } from "../db.js";
import { AppError } from "../errors.js";
import { Prisma } from "../generated/prisma/client.js";
import { withSecurity } from "../http/route-security.js";
import { DPOP_SIGNING_ALGS } from "./constants.js";

export interface ThirdPartyCaller {
  clientId: string;
  thirdPartyId: string;
  scopes: string[];
  grantId: string | null;
  accountId: string | null;
}

const DPOP_HEADER = /^DPoP ([A-Za-z0-9\-._~+/]+=*)$/;
const PROOF_WINDOW_SECONDS = 60;
const REPLAY_MODEL = "ResourceDPoPProof";

export function requireDpopAccessToken(deps: { provider: Provider; db: Database; publicBaseUrl: string; audience: string; scope: string }): RequestHandler {
  const challenge = (error: string) => ({ "WWW-Authenticate": `DPoP algs="${DPOP_SIGNING_ALGS.join(" ")}", error="${error}"` });
  const unauthorized = (error: "invalid_token" | "invalid_dpop_proof", description: string) =>
    new AppError(error, description, undefined, challenge(error));

  const handler: RequestHandler = async (req, res, next) => {
    const match = DPOP_HEADER.exec(req.get("authorization") ?? "");
    if (!match) throw unauthorized("invalid_token", "A DPoP-bound access token is required (Authorization: DPoP <token>)");
    const accessToken = match[1]!;
    const proof = req.get("dpop");
    if (!proof || proof.includes(",")) throw unauthorized("invalid_dpop_proof", "Exactly one DPoP proof is required");

    let payload: JWTPayload;
    let thumbprint: string;
    try {
      const verified = await jwtVerify(proof, EmbeddedJWK, { typ: "dpop+jwt", algorithms: [...DPOP_SIGNING_ALGS] });
      payload = verified.payload;
      thumbprint = await calculateJwkThumbprint(verified.protectedHeader.jwk!);
    } catch {
      throw unauthorized("invalid_dpop_proof", "The DPoP proof is not a valid signed dpop+jwt");
    }
    const expectedUrl = new URL(req.originalUrl, deps.publicBaseUrl);
    expectedUrl.search = "";
    const presentedUrl = URL.parse(String(payload.htu ?? ""));
    if (presentedUrl) {
      presentedUrl.search = "";
      presentedUrl.hash = "";
    }
    if (typeof payload.jti !== "string" || payload.jti.length < 8) throw unauthorized("invalid_dpop_proof", "DPoP proof jti is missing");
    if (typeof payload.iat !== "number" || Math.abs(Date.now() / 1000 - payload.iat) > PROOF_WINDOW_SECONDS) {
      throw unauthorized("invalid_dpop_proof", "DPoP proof iat is not recent enough");
    }
    if (payload.htm !== req.method) throw unauthorized("invalid_dpop_proof", "DPoP proof htm mismatch");
    if (presentedUrl?.href !== expectedUrl.href) throw unauthorized("invalid_dpop_proof", "DPoP proof htu mismatch");
    if (payload.ath !== createHash("sha256").update(accessToken).digest("base64url")) {
      throw unauthorized("invalid_dpop_proof", "DPoP proof ath mismatch");
    }

    const token = (await deps.provider.AccessToken.find(accessToken)) ?? (await deps.provider.ClientCredentials.find(accessToken));
    if (!token?.isValid) throw unauthorized("invalid_token", "The access token is not active");
    if (token.jkt !== thumbprint) throw unauthorized("invalid_token", "The access token is not bound to this DPoP key");
    const audiences = Array.isArray(token.aud) ? token.aud : [token.aud];
    if (!audiences.includes(deps.audience)) throw unauthorized("invalid_token", "The access token is not meant for this API");
    const scopes = String(token.scope ?? "").split(" ").filter(Boolean);
    if (!scopes.includes(deps.scope)) {
      throw new AppError("insufficient_scope", `The access token lacks the ${deps.scope} scope`, undefined, {
        "WWW-Authenticate": `DPoP error="insufficient_scope", scope="${deps.scope}"`,
      });
    }
    const application = await deps.db.application.findUnique({
      where: { clientId: String(token.clientId) },
      select: { status: true, thirdParty: { select: { id: true, status: true } } },
    });
    if (!application || application.status !== "ACTIVE" || application.thirdParty.status !== "ENABLED") {
      throw unauthorized("invalid_token", "The third party is not enabled");
    }

    try {
      await deps.db.oidcPayload.create({
        data: {
          type: REPLAY_MODEL,
          id: createHash("sha256").update(`${thumbprint}:${payload.jti}`).digest("base64url"),
          payload: {},
          expiresAt: new Date(Date.now() + 2 * PROOF_WINDOW_SECONDS * 1000),
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw unauthorized("invalid_dpop_proof", "DPoP proof was already used");
      }
      throw error;
    }

    const caller: ThirdPartyCaller = {
      clientId: String(token.clientId),
      thirdPartyId: application.thirdParty.id,
      scopes,
      grantId: "grantId" in token && token.grantId ? token.grantId : null,
      accountId: "accountId" in token && token.accountId ? token.accountId : null,
    };
    res.locals.caller = caller;
    next();
  };
  return withSecurity(handler, { scheme: "dpop", scope: deps.scope });
}

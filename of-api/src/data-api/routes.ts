import express, { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { EXCHANGE_PROFILE_HEADER, profileId, type AccessMeta, type ExchangeProfile } from "../exchange/profile.js";
import { PRODUCT_CATEGORIES } from "../oauth/authorization-details.js";
import type { ThirdPartyCaller } from "../oauth/resource-auth.js";
import type { DataRequestContext } from "./access-guard.js";
import type { PortabilityService } from "./portability-service.js";
import type { ProductDataService } from "./product-data-service.js";

export interface DataApiDeps {
  products: ProductDataService;
  portability: PortabilityService;
  profile: ExchangeProfile;
  authenticate: RequestHandler;
  now?: () => Date;
}

const json = express.json({ limit: "10kb" });
const identifier = z.string().trim().min(1, "must be 1 to 128 characters").max(128, "must be 1 to 128 characters");

const productsQuery = z.strictObject({
  categories: z
    .string()
    .transform((value) => [...new Set(value.split(",").map((item) => item.trim()))])
    .pipe(z.array(z.enum(PRODUCT_CATEGORIES, { error: `must be a comma-separated list of: ${PRODUCT_CATEGORIES.join(", ")}` })).min(1))
    .optional(),
});

const portabilityInput = z.strictObject({ consumer_loan_id: identifier });

export function createDataApiRouter(deps: DataApiDeps): Router {
  const { products, portability, profile, authenticate } = deps;
  const now = deps.now ?? (() => new Date());
  const router = Router();
  const activeProfile = profileId(profile);

  const context = (req: Request, res: Response): DataRequestContext => ({
    caller: res.locals.caller as ThirdPartyCaller,
    requestId: String(req.id),
    resource: `${req.method} ${req.baseUrl}${req.route.path}`,
  });
  const meta = (consent: { id: string }): AccessMeta => ({ consentId: consent.id, retrievedAt: now() });
  const send = (res: Response, body: unknown, status = 200) => {
    res.status(status).set({ [EXCHANGE_PROFILE_HEADER]: activeProfile, "Cache-Control": "no-store" }).json(body);
  };

  router.get("/customer", authenticate, async (req, res) => {
    const { consent, customer } = await products.customerProfile(context(req, res));
    send(res, profile.customerProfile(customer, meta(consent)));
  });

  router.get("/products", authenticate, async (req, res) => {
    const query = productsQuery.parse(req.query);
    const { consent, overview } = await products.products(context(req, res), query.categories);
    send(res, profile.products(overview, meta(consent)));
  });

  router.get("/products/deposit-accounts", authenticate, async (req, res) => {
    const { consent, accounts } = await products.depositAccounts(context(req, res));
    send(res, profile.depositAccounts(accounts, meta(consent)));
  });

  router.get("/products/consumer-loans", authenticate, async (req, res) => {
    const { consent, loans } = await products.consumerLoans(context(req, res));
    send(res, profile.consumerLoans(loans, meta(consent)));
  });

  router.get("/products/consumer-loans/:loanId", authenticate, async (req, res) => {
    const { consent, loan } = await products.consumerLoan(context(req, res), identifier.parse(req.params.loanId));
    send(res, profile.consumerLoan(loan, meta(consent)));
  });

  router.post("/portability-requests", authenticate, json, async (req, res) => {
    const input = portabilityInput.parse(req.body ?? {});
    const result = await portability.request(context(req, res), input.consumer_loan_id);
    res.location(`${req.baseUrl}/portability-requests/${result.package.request.id}`);
    send(res, profile.portabilityPackage(result.package, meta(result.consent)), 201);
  });

  router.get("/portability-requests/:id", authenticate, async (req, res) => {
    const { consent, request } = await portability.get(context(req, res), String(req.params.id));
    send(res, profile.portabilityRequest(request, meta(consent)));
  });

  return router;
}

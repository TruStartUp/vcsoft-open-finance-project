import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import { AppError } from "../errors.js";
import type { ThirdPartyStatus } from "../generated/prisma/client.js";
import { presentApplication, presentThirdParty } from "./presenters.js";
import { applicationInputSchema, registrationInputSchema, statusChangeInput, statusFilter, type RegistrySchemaOptions } from "./schemas.js";
import type { ThirdPartyService } from "./third-party-service.js";

const json = express.json({ limit: "100kb" });
const uuid = z.uuid({ error: "must be a UUID" });

const parseId = (value: unknown): string => {
  const result = uuid.safeParse(value);
  if (!result.success) throw new AppError("third_party_not_found", "Third party not found");
  return result.data;
};

export function createRegistryRouter(service: ThirdPartyService, options: RegistrySchemaOptions, rateLimit: RequestHandler): Router {
  const router = Router();
  const registrationInput = registrationInputSchema(options);
  router.post("/third-parties", rateLimit, json, async (req, res) => {
    const input = registrationInput.parse(req.body ?? {});
    const thirdParty = await service.register(input, "third_party:registration", String(req.id));
    res.status(201).json(presentThirdParty(thirdParty));
  });
  return router;
}

const ACTIONS = new Map<string, ThirdPartyStatus>([
  ["enable", "ENABLED"],
  ["suspend", "SUSPENDED"],
  ["revoke", "REVOKED"],
]);

export function createAdminRouter(service: ThirdPartyService, options: RegistrySchemaOptions): Router {
  const router = Router();
  const applicationInput = applicationInputSchema(options);

  router.get("/third-parties", async (req, res) => {
    const { status } = statusFilter.parse(req.query);
    const thirdParties = await service.list(status?.toUpperCase() as ThirdPartyStatus | undefined);
    res.json({ data: thirdParties.map(presentThirdParty) });
  });

  router.get("/third-parties/:id", async (req, res) => {
    res.json(presentThirdParty(await service.get(parseId(req.params.id))));
  });

  router.post("/third-parties/:id/applications", json, async (req, res) => {
    const application = await service.addApplication(parseId(req.params.id), applicationInput.parse(req.body ?? {}), String(res.locals.actor), String(req.id));
    res.status(201).json(presentApplication(application));
  });

  router.post("/third-parties/:id/:action", json, async (req, res) => {
    const target = ACTIONS.get(req.params.action);
    if (!target) throw new AppError("route_not_found", `No route for ${req.method} ${req.path}`);
    const { reason } = statusChangeInput.parse(req.body ?? {});
    const thirdParty = await service.changeStatus(parseId(req.params.id), target, { reason, actor: String(res.locals.actor), requestId: String(req.id) });
    res.json(presentThirdParty(thirdParty));
  });

  return router;
}

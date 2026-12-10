import express, { Router, type RequestHandler } from "express";
import type { ThirdPartyCaller } from "../oauth/resource-auth.js";
import { presentOwnApplication } from "./presenters.js";
import { applicationUpdateSchema, type RegistrySchemaOptions } from "./schemas.js";
import type { ThirdPartyService } from "./third-party-service.js";

const json = express.json({ limit: "100kb" });

export function createOwnApplicationRouter(service: ThirdPartyService, authenticate: RequestHandler, options: RegistrySchemaOptions): Router {
  const router = Router();
  const updateInput = applicationUpdateSchema(options);
  router.use(authenticate);

  router.get("/", async (_req, res) => {
    const caller = res.locals.caller as ThirdPartyCaller;
    res.set("Cache-Control", "no-store").json(presentOwnApplication(await service.findApplication(caller.clientId)));
  });

  router.patch("/", json, async (req, res) => {
    const caller = res.locals.caller as ThirdPartyCaller;
    const application = await service.updateApplication(caller.clientId, updateInput.parse(req.body ?? {}), String(req.id));
    res.set("Cache-Control", "no-store").json(presentOwnApplication(application));
  });

  return router;
}

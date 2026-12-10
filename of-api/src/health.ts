import { Router } from "express";
import type { CustomerDataSource } from "./data-source/index.js";
import type { Database } from "./db.js";

export function createHealthRouter(db: Database, dataSource: CustomerDataSource): Router {
  const router = Router();
  router.get("/", async (req, res) => {
    const [database, source] = await Promise.all([
      db.$queryRaw`SELECT 1`.then(
        () => "ok" as const,
        (err: unknown) => {
          req.log?.error({ err }, "database health check failed");
          return "unavailable" as const;
        },
      ),
      dataSource.checkHealth().then(
        (health) => (health.ok ? ("ok" as const) : ("unavailable" as const)),
        () => "unavailable" as const,
      ),
    ]);
    const ok = database === "ok" && source === "ok";
    res
      .status(ok ? 200 : 503)
      .set("Cache-Control", "no-store")
      .json({ status: ok ? "ok" : "unavailable", checks: { database, customer_data_source: source }, data_source: dataSource.kind });
  });
  return router;
}

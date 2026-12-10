import { Router } from "express";
import type { CustomerDataSource } from "./data-source/index.js";
import { SimulatedCustomerDataSource } from "./data-source/simulated/simulated-customer-data-source.js";
import { AppError } from "./errors.js";

export function createSandboxRouter(dataSource: CustomerDataSource): Router {
  const router = Router();
  router.get("/consumers", (_req, res) => {
    if (!(dataSource instanceof SimulatedCustomerDataSource)) {
      throw new AppError("sandbox_not_available", "Test consumers only exist with the simulated customer data source");
    }
    const { customers, loans, accounts } = dataSource.snapshot();
    res.set("Cache-Control", "no-store").json({
      data_source: dataSource.kind,
      data: customers.map((customer) => ({
        document_type: customer.documentType,
        document_number: customer.documentNumber,
        given_names: customer.givenNames,
        family_names: customer.familyNames,
        city: customer.city,
        consumer_loans: loans.filter((loan) => loan.customerId === customer.id).length,
        deposit_accounts: accounts.filter((account) => account.customerId === customer.id).length,
      })),
    });
  });
  return router;
}

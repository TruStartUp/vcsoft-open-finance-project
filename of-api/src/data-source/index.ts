import type { DataSourceConfig } from "../config.js";
import type { CustomerDataSource } from "./customer-data-source.js";
import { SimulatedCustomerDataSource } from "./simulated/simulated-customer-data-source.js";

export * from "./customer-data-source.js";
export { DataSourceInvalidResponseError, ValidatedCustomerDataSource } from "./validated-data-source.js";

export function createCustomerDataSource(config: DataSourceConfig): CustomerDataSource {
  switch (config.kind) {
    case "simulated":
      return new SimulatedCustomerDataSource(config);
  }
}

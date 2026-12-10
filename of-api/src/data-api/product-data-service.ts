import type { CustomerDataSource } from "../data-source/index.js";
import { AppError } from "../errors.js";
import { PRODUCT_CATEGORIES, type ProductCategory } from "../oauth/authorization-details.js";
import type { DataAccessGuard, DataRequestContext } from "./access-guard.js";

export class ProductDataService {
  constructor(
    private readonly guard: DataAccessGuard,
    private readonly dataSource: CustomerDataSource,
  ) {}

  async customerProfile(ctx: DataRequestContext) {
    const access = await this.guard.authorize(ctx, { categories: ["customer_profile"] });
    const customer = await this.guard.read(ctx, access, () => this.dataSource.findCustomer(access.consent.subjectId));
    if (!customer) {
      await this.guard.deny(ctx, access.consent, "customer_not_found", access.categories);
      throw new AppError("customer_not_found", "The customer data source does not know this consumer");
    }
    await this.guard.record(ctx, access);
    return { consent: access.consent, customer };
  }

  async products(ctx: DataRequestContext, requested?: readonly ProductCategory[]) {
    const access = await this.guard.authorize(ctx, requested ? { categories: requested } : { anyOf: PRODUCT_CATEGORIES });
    const subjectId = access.consent.subjectId;
    const includes = (category: ProductCategory) => access.categories.includes(category);
    const [depositAccounts, consumerLoans] = await this.guard.read(ctx, access, () =>
      Promise.all([
        includes("deposit_accounts") ? this.dataSource.listDepositAccounts(subjectId) : undefined,
        includes("consumer_loans") ? this.dataSource.listConsumerLoans(subjectId) : undefined,
      ]),
    );
    await this.guard.record(ctx, access, { deposit_accounts: depositAccounts?.length ?? null, consumer_loans: consumerLoans?.length ?? null });
    return {
      consent: access.consent,
      overview: {
        categories: access.categories as ProductCategory[],
        ...(depositAccounts ? { depositAccounts } : {}),
        ...(consumerLoans ? { consumerLoans } : {}),
      },
    };
  }

  async depositAccounts(ctx: DataRequestContext) {
    const access = await this.guard.authorize(ctx, { categories: ["deposit_accounts"] });
    const accounts = await this.guard.read(ctx, access, () => this.dataSource.listDepositAccounts(access.consent.subjectId));
    await this.guard.record(ctx, access, { records: accounts.length });
    return { consent: access.consent, accounts };
  }

  async consumerLoans(ctx: DataRequestContext) {
    const access = await this.guard.authorize(ctx, { categories: ["consumer_loans"] });
    const loans = await this.guard.read(ctx, access, () => this.dataSource.listConsumerLoans(access.consent.subjectId));
    await this.guard.record(ctx, access, { records: loans.length });
    return { consent: access.consent, loans };
  }

  async consumerLoan(ctx: DataRequestContext, loanId: string) {
    const access = await this.guard.authorize(ctx, { categories: ["consumer_loans"] });
    const loan = await this.guard.read(ctx, access, () => this.dataSource.findConsumerLoan(access.consent.subjectId, loanId));
    if (!loan) {
      await this.guard.deny(ctx, access.consent, "consumer_loan_not_found", access.categories, { consumer_loan_id: loanId });
      throw new AppError("consumer_loan_not_found", "The consumer has no consumer loan with this identifier");
    }
    await this.guard.record(ctx, access, { consumer_loan_id: loanId });
    return { consent: access.consent, loan };
  }
}

export const isProductCategory = (value: string): value is ProductCategory => (PRODUCT_CATEGORIES as readonly string[]).includes(value);

import { errors, type AuthorizationDetail, type KoaContextWithOIDC } from "oidc-provider";
import { z } from "zod";

export const CUSTOMER_DATA_ACCESS = "customer_data_access";
export const DATA_CATEGORIES = ["customer_profile", "consumer_loans", "deposit_accounts", "consumer_loan_portability"] as const;
export type DataCategory = (typeof DATA_CATEGORIES)[number];
export const PRODUCT_CATEGORIES = ["deposit_accounts", "consumer_loans"] as const satisfies readonly DataCategory[];
export type ProductCategory = (typeof PRODUCT_CATEGORIES)[number];
export const PORTABILITY_CATEGORY = "consumer_loan_portability" satisfies DataCategory;
export const PORTABILITY_PURPOSE = "credit_portability_assessment";

const DAY_MS = 86_400_000;
const unique = (values: readonly string[]) => new Set(values).size === values.length;

export function customerDataAccessSchema(maxValidityDays: number, now: () => Date = () => new Date()) {
  return z
    .object({
      type: z.literal(CUSTOMER_DATA_ACCESS),
      actions: z
        .array(z.literal("read", { error: 'only "read" is supported' }), { error: 'must be ["read"]' })
        .min(1, 'must be ["read"]')
        .refine(unique, "must not repeat actions"),
      datatypes: z
        .array(z.enum(DATA_CATEGORIES, { error: `must be one of: ${DATA_CATEGORIES.join(", ")}` }), {
          error: "must be a non-empty array of data categories",
        })
        .min(1, "must be a non-empty array of data categories")
        .refine(unique, "must not repeat data categories"),
      purpose: z
        .string({ error: "is required" })
        .regex(/^[a-z][a-z0-9_]{2,63}$/, "must be a purpose code of 3 to 64 lowercase letters, digits or underscores"),
      purpose_description: z
        .string({ error: "is required" })
        .trim()
        .min(10, "must be between 10 and 500 characters")
        .max(500, "must be between 10 and 500 characters"),
      expires_at: z.iso.datetime({ offset: true, error: "must be an RFC 3339 date-time" }),
    })
    .strict()
    .superRefine((detail, ctx) => {
      if (detail.datatypes.includes(PORTABILITY_CATEGORY)) {
        if (detail.purpose !== PORTABILITY_PURPOSE) {
          ctx.addIssue({ code: "custom", path: ["purpose"], message: `must be ${PORTABILITY_PURPOSE} when ${PORTABILITY_CATEGORY} is requested` });
        }
        if (!detail.datatypes.includes("consumer_loans")) {
          ctx.addIssue({ code: "custom", path: ["datatypes"], message: `${PORTABILITY_CATEGORY} requires consumer_loans to identify the loan` });
        }
      }
      const expiresAt = Date.parse(detail.expires_at);
      const current = now().getTime();
      if (expiresAt <= current) {
        ctx.addIssue({ code: "custom", path: ["expires_at"], message: "must be in the future" });
      } else if (expiresAt > current + maxValidityDays * DAY_MS) {
        ctx.addIssue({ code: "custom", path: ["expires_at"], message: `must be at most ${maxValidityDays} days from now` });
      }
    });
}

export type CustomerDataAccessDetail = z.infer<ReturnType<typeof customerDataAccessSchema>>;

export function createCustomerDataAccessValidator(maxValidityDays: number) {
  const schema = customerDataAccessSchema(maxValidityDays);
  return (ctx: KoaContextWithOIDC, detail: AuthorizationDetail): void => {
    const requested = ctx.oidc.params?.authorization_details;
    if (typeof requested === "string" && (JSON.parse(requested) as unknown[]).length > 1) {
      throw new errors.InvalidAuthorizationDetails(`only one ${CUSTOMER_DATA_ACCESS} detail is allowed per request; each purpose needs its own consent`);
    }
    const result = schema.safeParse(detail);
    if (!result.success) {
      const issue = result.error.issues[0]!;
      const path = issue.path.length > 0 ? issue.path.join(".") : "detail";
      throw new errors.InvalidAuthorizationDetails(`${CUSTOMER_DATA_ACCESS}.${path} ${issue.message}`);
    }
  };
}

import { z } from "zod";
import { TARGET_REFUSAL_MESSAGES, checkTargetUrl, type TargetPolicy } from "../notifications/target-policy.js";
import { DEFAULT_APPLICATION_SCOPE, OIDC_SCOPES, RESOURCE_SCOPES, SUPPORTED_GRANT_TYPES } from "../oauth/constants.js";

const NIT_WEIGHTS = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];
const PRIVATE_JWK_MEMBERS = ["d", "p", "q", "dp", "dq", "qi", "oth", "k"];
const ALLOWED_SCOPES = new Set<string>([...OIDC_SCOPES, ...RESOURCE_SCOPES]);

export function nitCheckDigit(nit: string): number {
  const sum = [...nit].reverse().reduce((total, digit, index) => total + Number(digit) * NIT_WEIGHTS[index]!, 0);
  const remainder = sum % 11;
  return remainder > 1 ? 11 - remainder : remainder;
}

const httpsUrl = z.url({ protocol: /^https$/, error: "must be an absolute https URL" });

export type RegistrySchemaOptions = TargetPolicy;

const notificationUri = (policy: RegistrySchemaOptions) =>
  z
    .url({ protocol: /^https?$/, error: "must be an absolute https URL" })
    .max(2048, "must be at most 2048 characters")
    .superRefine((value, ctx) => {
      const refusal = checkTargetUrl(value, policy);
      if (refusal) ctx.addIssue({ code: "custom", message: TARGET_REFUSAL_MESSAGES[refusal] });
    });

const publicJwk = z
  .looseObject({
    kty: z.enum(["EC", "RSA", "OKP"], { error: "kty must be EC, RSA or OKP" }),
    use: z.literal("sig", { error: 'use must be "sig"' }).optional(),
  })
  .refine((key) => PRIVATE_JWK_MEMBERS.every((member) => !(member in key)), {
    message: "must be a public key (private key members are not allowed)",
  });

const jwksSchema = z.strictObject({ keys: z.array(publicJwk).min(1, "must contain at least one key").max(10, "must contain at most 10 keys") });

export const applicationInputSchema = (options: RegistrySchemaOptions) => z
  .strictObject({
    client_name: z.string({ error: "is required" }).trim().min(3, "must be 3 to 120 characters").max(120, "must be 3 to 120 characters"),
    redirect_uris: z.array(httpsUrl).max(10, "must have at most 10 entries").default([]),
    grant_types: z
      .array(z.enum(SUPPORTED_GRANT_TYPES, { error: `must be one of: ${SUPPORTED_GRANT_TYPES.join(", ")}` }))
      .min(1, "must not be empty")
      .default(["authorization_code", "refresh_token", "client_credentials"])
      .transform((values) => [...new Set(values)]),
    scope: z
      .string()
      .trim()
      .default(DEFAULT_APPLICATION_SCOPE)
      .refine((value) => value.split(/\s+/).every((scope) => ALLOWED_SCOPES.has(scope)), {
        message: `must only contain: ${[...ALLOWED_SCOPES].join(" ")}`,
      })
      .transform((value) => [...new Set(value.split(/\s+/))].join(" ")),
    jwks: jwksSchema.optional(),
    jwks_uri: httpsUrl.optional(),
    notification_uri: notificationUri(options).optional(),
  })
  .superRefine((app, ctx) => {
    if ((app.jwks === undefined) === (app.jwks_uri === undefined)) {
      ctx.addIssue({ code: "custom", path: ["jwks"], message: "exactly one of jwks or jwks_uri is required" });
    }
    if (app.grant_types.includes("authorization_code") && app.redirect_uris.length === 0) {
      ctx.addIssue({ code: "custom", path: ["redirect_uris"], message: "is required for the authorization_code grant" });
    }
    if (app.grant_types.includes("refresh_token") && !app.grant_types.includes("authorization_code")) {
      ctx.addIssue({ code: "custom", path: ["grant_types"], message: "refresh_token requires authorization_code" });
    }
  });

export const registrationInputSchema = (options: RegistrySchemaOptions) => z.strictObject({
  legal_name: z.string({ error: "is required" }).trim().min(3, "must be 3 to 200 characters").max(200, "must be 3 to 200 characters"),
  tax_id: z
    .string({ error: "is required" })
    .trim()
    .regex(/^\d{9}-\d$/, "must be a NIT with its check digit, e.g. 900123456-7")
    .refine((value) => nitCheckDigit(value.slice(0, 9)) === Number(value.slice(10)), { message: "has an invalid check digit" }),
  contact_email: z.email({ error: "must be an email address" }),
  application: applicationInputSchema(options),
});

export const statusChangeInput = z.strictObject({
  reason: z.string().trim().min(3, "must be 3 to 500 characters").max(500, "must be 3 to 500 characters").optional(),
});

export const statusFilter = z.strictObject({
  status: z.enum(["pending", "enabled", "suspended", "revoked"], { error: "must be pending, enabled, suspended or revoked" }).optional(),
});

export const applicationUpdateSchema = (options: RegistrySchemaOptions) =>
  z
    .strictObject({
      notification_uri: notificationUri(options).nullable().optional(),
      jwks: jwksSchema.optional(),
      jwks_uri: httpsUrl.optional(),
    })
    .superRefine((update, ctx) => {
      if (Object.keys(update).length === 0) {
        ctx.addIssue({ code: "custom", path: [], message: "must change at least one of notification_uri, jwks or jwks_uri" });
      }
      if (update.jwks !== undefined && update.jwks_uri !== undefined) {
        ctx.addIssue({ code: "custom", path: ["jwks"], message: "send either jwks or jwks_uri, not both" });
      }
    });

export type ApplicationUpdate = z.infer<ReturnType<typeof applicationUpdateSchema>>;
export type ApplicationInput = z.infer<ReturnType<typeof applicationInputSchema>>;
export type RegistrationInput = z.infer<ReturnType<typeof registrationInputSchema>>;

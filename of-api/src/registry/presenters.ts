import type { Application, ThirdParty, ThirdPartyStatusChange } from "../generated/prisma/client.js";

export function presentApplication(application: Application) {
  return {
    client_id: application.clientId,
    client_name: application.name,
    status: application.status.toLowerCase(),
    grant_types: application.grantTypes,
    redirect_uris: application.redirectUris,
    scope: application.scope,
    token_endpoint_auth_method: "private_key_jwt",
    jwks_uri: application.jwksUri,
    jwks: application.jwks,
    notification_uri: application.notificationUri,
    created_at: application.createdAt.toISOString(),
  };
}

export function presentOwnApplication(application: Application & { thirdParty: ThirdParty }) {
  return {
    ...presentApplication(application),
    updated_at: application.updatedAt.toISOString(),
    third_party: {
      id: application.thirdParty.id,
      legal_name: application.thirdParty.legalName,
      tax_id: application.thirdParty.taxId,
      status: application.thirdParty.status.toLowerCase(),
    },
  };
}

export function presentThirdParty(
  thirdParty: ThirdParty & { applications?: Application[]; statusHistory?: ThirdPartyStatusChange[] },
) {
  return {
    id: thirdParty.id,
    legal_name: thirdParty.legalName,
    tax_id: thirdParty.taxId,
    contact_email: thirdParty.contactEmail,
    status: thirdParty.status.toLowerCase(),
    status_reason: thirdParty.statusReason,
    status_changed_at: thirdParty.statusChangedAt.toISOString(),
    created_at: thirdParty.createdAt.toISOString(),
    ...(thirdParty.applications ? { applications: thirdParty.applications.map(presentApplication) } : {}),
    ...(thirdParty.statusHistory
      ? {
          status_history: thirdParty.statusHistory.map((change) => ({
            from: change.fromStatus?.toLowerCase() ?? null,
            to: change.toStatus.toLowerCase(),
            reason: change.reason,
            actor: change.actor,
            occurred_at: change.occurredAt.toISOString(),
          })),
        }
      : {}),
  };
}

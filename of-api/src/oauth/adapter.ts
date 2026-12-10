import { errors, type Adapter, type AdapterFactory, type AdapterPayload, type ClientMetadata } from "oidc-provider";
import { currentClient, type Database } from "../db.js";
import type { Application, Prisma, ThirdParty } from "../generated/prisma/client.js";
import { CUSTOMER_DATA_ACCESS } from "./authorization-details.js";

const GRANT_BOUND_MODELS = ["AccessToken", "AuthorizationCode", "RefreshToken", "DeviceCode", "BackchannelAuthenticationRequest"];

export const CLIENT_ARTIFACT_MODELS = {
  shortLived: ["AccessToken", "AuthorizationCode", "ClientCredentials", "PushedAuthorizationRequest"],
  all: ["AccessToken", "AuthorizationCode", "ClientCredentials", "PushedAuthorizationRequest", "RefreshToken", "Grant"],
} as const;

export class PrismaOidcAdapter implements Adapter {
  constructor(
    private readonly db: Database,
    private readonly type: string,
  ) {}

  async upsert(id: string, payload: AdapterPayload, expiresIn?: number): Promise<void> {
    const columns = {
      payload: payload as Prisma.InputJsonValue,
      grantId: payload.grantId ?? null,
      userCode: payload.userCode ?? null,
      uid: payload.uid ?? null,
      clientId: payload.clientId ?? null,
      expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000) : null,
    };
    await currentClient(this.db).oidcPayload.upsert({
      where: { type_id: { type: this.type, id } },
      create: { type: this.type, id, ...columns },
      update: columns,
    });
  }

  async find(id: string): Promise<AdapterPayload | undefined> {
    return toPayload(await currentClient(this.db).oidcPayload.findUnique({ where: { type_id: { type: this.type, id } } }));
  }

  async findByUid(uid: string): Promise<AdapterPayload | undefined> {
    return toPayload(await currentClient(this.db).oidcPayload.findFirst({ where: { type: this.type, uid } }));
  }

  async findByUserCode(userCode: string): Promise<AdapterPayload | undefined> {
    return toPayload(await this.db.oidcPayload.findFirst({ where: { type: this.type, userCode } }));
  }

  async consume(id: string): Promise<void> {
    await currentClient(this.db).oidcPayload.updateMany({ where: { type: this.type, id }, data: { consumedAt: new Date() } });
  }

  async destroy(id: string): Promise<void> {
    await currentClient(this.db).oidcPayload.deleteMany({ where: { type: this.type, id } });
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    await currentClient(this.db).oidcPayload.deleteMany({ where: { grantId, type: { in: GRANT_BOUND_MODELS } } });
  }
}

function toPayload(
  row: { payload: unknown; expiresAt: Date | null; consumedAt: Date | null } | null,
): AdapterPayload | undefined {
  if (!row || (row.expiresAt && row.expiresAt.getTime() <= Date.now())) return undefined;
  const payload = row.payload as AdapterPayload;
  return row.consumedAt ? { ...payload, consumed: Math.floor(row.consumedAt.getTime() / 1000) } : payload;
}

export function toClientMetadata(application: Application): ClientMetadata {
  const authorizationCode = application.grantTypes.includes("authorization_code");
  return {
    client_id: application.clientId,
    client_name: application.name,
    grant_types: application.grantTypes,
    response_types: authorizationCode ? ["code"] : [],
    redirect_uris: application.redirectUris,
    scope: application.scope,
    token_endpoint_auth_method: "private_key_jwt",
    dpop_bound_access_tokens: true,
    require_pushed_authorization_requests: true,
    authorization_details_types: [CUSTOMER_DATA_ACCESS],
    ...(application.jwksUri
      ? { jwks_uri: application.jwksUri }
      : { jwks: application.jwks as unknown as ClientMetadata["jwks"] }),
  };
}

export class RegistryClientAdapter implements Adapter {
  constructor(private readonly db: Database) {}

  async find(clientId: string): Promise<AdapterPayload | undefined> {
    const application: (Application & { thirdParty: Pick<ThirdParty, "status"> }) | null =
      await this.db.application.findUnique({
        where: { clientId },
        include: { thirdParty: { select: { status: true } } },
      });
    if (!application) return undefined;
    if (application.thirdParty.status !== "ENABLED") {
      throw new errors.InvalidClientAuth(`third_party_${application.thirdParty.status.toLowerCase()}`);
    }
    if (application.status !== "ACTIVE") {
      throw new errors.InvalidClientAuth("application_disabled");
    }
    return toClientMetadata(application) as AdapterPayload;
  }

  upsert(): Promise<void> {
    return readOnly();
  }

  findByUid(): Promise<undefined> {
    return Promise.resolve(undefined);
  }

  findByUserCode(): Promise<undefined> {
    return Promise.resolve(undefined);
  }

  consume(): Promise<void> {
    return readOnly();
  }

  destroy(): Promise<void> {
    return readOnly();
  }

  revokeByGrantId(): Promise<void> {
    return readOnly();
  }
}

function readOnly(): Promise<never> {
  return Promise.reject(new Error("OAuth clients are managed by the third-party registry"));
}

export function createAdapterFactory(db: Database): AdapterFactory {
  return (name) => (name === "Client" ? new RegistryClientAdapter(db) : new PrismaOidcAdapter(db, name));
}

export async function purgeExpiredOidcPayloads(db: Database): Promise<number> {
  const { count } = await db.oidcPayload.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  return count;
}

import { randomBytes } from "node:crypto";
import { ACCESS_EVENTS, type AccessEventType, type AccessLog } from "../audit/access-log.js";
import { withTransaction, type Database } from "../db.js";
import { AppError } from "../errors.js";
import { Prisma, type Application, type ThirdParty, type ThirdPartyStatus, type ThirdPartyStatusChange } from "../generated/prisma/client.js";
import { CLIENT_ARTIFACT_MODELS, toClientMetadata } from "../oauth/adapter.js";
import type { ApplicationInput, ApplicationUpdate, RegistrationInput } from "./schemas.js";

export type ApplicationWithThirdParty = Application & { thirdParty: ThirdParty };

export type ThirdPartyDetail = ThirdParty & { applications: Application[]; statusHistory: ThirdPartyStatusChange[] };

export type ClientMetadataValidator = (metadata: ReturnType<typeof toClientMetadata>) => Promise<void>;

export type ThirdPartyStatusListener = (change: {
  thirdPartyId: string;
  to: ThirdPartyStatus;
  actor: string;
  requestId?: string | undefined;
}) => Promise<unknown>;

export const STATUS_TRANSITIONS: Record<ThirdPartyStatus, readonly ThirdPartyStatus[]> = {
  PENDING: ["ENABLED", "REVOKED"],
  ENABLED: ["SUSPENDED", "REVOKED"],
  SUSPENDED: ["ENABLED", "REVOKED"],
  REVOKED: [],
};

const REASON_REQUIRED: readonly ThirdPartyStatus[] = ["SUSPENDED", "REVOKED"];

const detailInclude = {
  applications: { orderBy: { createdAt: "asc" } },
  statusHistory: { orderBy: { occurredAt: "asc" } },
} as const;

export class ThirdPartyService {
  constructor(
    private readonly db: Database,
    private readonly accessLog: AccessLog,
    private readonly validateClientMetadata: ClientMetadataValidator,
    private readonly onStatusChange?: ThirdPartyStatusListener,
  ) {}

  async register(input: RegistrationInput, actor: string, requestId?: string): Promise<ThirdPartyDetail> {
    const application = await this.#buildApplication(input.application);
    try {
      return await withTransaction(this.db, async (tx) => {
        const created = await tx.thirdParty.create({
          data: {
            legalName: input.legal_name,
            taxId: input.tax_id,
            contactEmail: input.contact_email,
            applications: { create: application },
            statusHistory: { create: { toStatus: "PENDING", actor } },
          },
          include: detailInclude,
        });
        await this.accessLog.append({
          eventType: ACCESS_EVENTS.thirdPartyRegistered,
          outcome: "ALLOWED",
          thirdPartyId: created.id,
          clientId: application.clientId,
          requestId: requestId ?? null,
          details: { from: null, to: "pending", actor, client_ids: [application.clientId] },
        });
        return created;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new AppError("third_party_already_registered", "A third party with this tax id is already registered");
      }
      throw error;
    }
  }

  async addApplication(thirdPartyId: string, input: ApplicationInput, actor: string, requestId?: string): Promise<Application> {
    const thirdParty = await this.#find(thirdPartyId);
    if (thirdParty.status === "REVOKED") {
      throw new AppError("third_party_revoked", "Applications cannot be added to a revoked third party");
    }
    const application = await this.#buildApplication(input);
    return withTransaction(this.db, async (tx) => {
      const created = await tx.application.create({ data: { ...application, thirdPartyId } });
      await this.accessLog.append({
        eventType: ACCESS_EVENTS.applicationRegistered,
        outcome: "ALLOWED",
        thirdPartyId,
        clientId: created.clientId,
        requestId: requestId ?? null,
        details: { actor, grant_types: created.grantTypes, scope: created.scope },
      });
      return created;
    });
  }

  async findApplication(clientId: string): Promise<ApplicationWithThirdParty> {
    const application = await this.db.application.findUnique({ where: { clientId }, include: { thirdParty: true } });
    if (!application) throw new AppError("application_not_found", "The application is not registered");
    return application;
  }

  async updateApplication(clientId: string, update: ApplicationUpdate, requestId?: string): Promise<ApplicationWithThirdParty> {
    const current = await this.findApplication(clientId);
    const keys = update.jwks ? { jwks: update.jwks, jwksUri: null } : update.jwks_uri ? { jwks: null, jwksUri: update.jwks_uri } : null;
    if (keys) await this.#validateMetadata({ ...current, ...keys } as Application);
    const changed = [
      ...(update.notification_uri !== undefined ? ["notification_uri"] : []),
      ...(update.jwks ? ["jwks"] : []),
      ...(update.jwks_uri ? ["jwks_uri"] : []),
    ];
    return withTransaction(this.db, async (tx) => {
      const application = await tx.application.update({
        where: { id: current.id },
        data: {
          ...(update.notification_uri !== undefined ? { notificationUri: update.notification_uri } : {}),
          ...(keys ? { jwks: (keys.jwks ?? Prisma.DbNull) as Prisma.InputJsonValue | typeof Prisma.DbNull, jwksUri: keys.jwksUri } : {}),
        },
        include: { thirdParty: true },
      });
      await this.accessLog.append({
        eventType: ACCESS_EVENTS.applicationUpdated,
        outcome: "ALLOWED",
        thirdPartyId: application.thirdPartyId,
        clientId: application.clientId,
        reason: "updated_by_third_party",
        requestId: requestId ?? null,
        details: { actor: `third_party:${application.clientId}`, changed },
      });
      return application;
    });
  }

  async list(status?: ThirdPartyStatus): Promise<(ThirdParty & { applications: Application[] })[]> {
    return this.db.thirdParty.findMany({
      where: status ? { status } : {},
      include: { applications: { orderBy: { createdAt: "asc" } } },
      orderBy: { createdAt: "asc" },
    });
  }

  async get(id: string): Promise<ThirdPartyDetail> {
    const thirdParty = await this.db.thirdParty.findUnique({ where: { id }, include: detailInclude });
    if (!thirdParty) throw notFound();
    return thirdParty;
  }

  async changeStatus(
    id: string,
    target: ThirdPartyStatus,
    options: { reason?: string | undefined; actor: string; requestId?: string | undefined },
  ): Promise<ThirdPartyDetail> {
    if (REASON_REQUIRED.includes(target) && !options.reason) {
      throw new AppError("reason_required", `A reason is required to move a third party to ${target.toLowerCase()}`);
    }
    await withTransaction(this.db, async (tx) => {
      const current = await tx.thirdParty.findUnique({ where: { id }, include: { applications: { select: { clientId: true } } } });
      if (!current) throw notFound();
      if (!STATUS_TRANSITIONS[current.status].includes(target)) {
        throw new AppError("invalid_status_transition", `A ${current.status.toLowerCase()} third party cannot become ${target.toLowerCase()}`, {
          from: current.status.toLowerCase(),
          to: target.toLowerCase(),
          allowed: STATUS_TRANSITIONS[current.status].map((status) => status.toLowerCase()),
        });
      }
      const { count } = await tx.thirdParty.updateMany({
        where: { id, status: current.status },
        data: { status: target, statusReason: options.reason ?? null, statusChangedAt: new Date() },
      });
      if (count !== 1) throw new AppError("status_change_conflict", "The third party status changed concurrently; retry");
      await tx.thirdPartyStatusChange.create({
        data: { thirdPartyId: id, fromStatus: current.status, toStatus: target, reason: options.reason ?? null, actor: options.actor },
      });
      const clientIds = current.applications.map((application) => application.clientId);
      await this.accessLog.append({
        eventType: statusEvent(current.status, target),
        outcome: "ALLOWED",
        thirdPartyId: id,
        reason: options.reason ?? null,
        requestId: options.requestId ?? null,
        details: { from: current.status.toLowerCase(), to: target.toLowerCase(), actor: options.actor, client_ids: clientIds },
      });
      if (clientIds.length > 0 && (target === "SUSPENDED" || target === "REVOKED")) {
        const models = target === "REVOKED" ? CLIENT_ARTIFACT_MODELS.all : CLIENT_ARTIFACT_MODELS.shortLived;
        await tx.oidcPayload.deleteMany({ where: { clientId: { in: clientIds }, type: { in: [...models] } } });
      }
      await this.onStatusChange?.({ thirdPartyId: id, to: target, actor: options.actor, requestId: options.requestId });
    });
    return this.get(id);
  }

  async #find(id: string): Promise<ThirdParty> {
    const thirdParty = await this.db.thirdParty.findUnique({ where: { id } });
    if (!thirdParty) throw notFound();
    return thirdParty;
  }

  async #buildApplication(input: ApplicationInput) {
    const application = {
      clientId: randomBytes(18).toString("base64url"),
      name: input.client_name,
      redirectUris: input.redirect_uris,
      grantTypes: input.grant_types,
      scope: input.scope,
      jwks: (input.jwks ?? Prisma.DbNull) as Prisma.InputJsonValue | typeof Prisma.DbNull,
      jwksUri: input.jwks_uri ?? null,
      notificationUri: input.notification_uri ?? null,
    };
    await this.#validateMetadata({ ...application, jwks: input.jwks ?? null } as unknown as Application);
    return application;
  }

  async #validateMetadata(application: Application): Promise<void> {
    try {
      await this.validateClientMetadata(toClientMetadata(application));
    } catch (error) {
      const err = error as { error?: string; error_description?: string };
      if (typeof err.error === "string") {
        const code = err.error === "invalid_redirect_uri" ? "invalid_redirect_uri" : "invalid_client_metadata";
        throw new AppError(code, err.error_description ?? "Invalid client metadata");
      }
      throw error;
    }
  }
}

function statusEvent(from: ThirdPartyStatus, to: ThirdPartyStatus): AccessEventType {
  switch (to) {
    case "ENABLED":
      return from === "SUSPENDED" ? ACCESS_EVENTS.thirdPartyReenabled : ACCESS_EVENTS.thirdPartyEnabled;
    case "SUSPENDED":
      return ACCESS_EVENTS.thirdPartySuspended;
    case "REVOKED":
      return ACCESS_EVENTS.thirdPartyRevoked;
    case "PENDING":
      return ACCESS_EVENTS.thirdPartyRegistered;
  }
}

function notFound(): AppError {
  return new AppError("third_party_not_found", "Third party not found");
}

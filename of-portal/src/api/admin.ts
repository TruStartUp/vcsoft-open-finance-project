import { ApiError, requestJson, type RequestOptions } from "./http";
import type {
  AccessLogEntry,
  ChainVerification,
  Consent,
  ConsentDetail,
  ConsentNotification,
  Page,
  PortabilityRequest,
  ThirdParty,
  ThirdPartyAction,
  ThirdPartyDetail,
  ThirdPartyStatus,
} from "./types";

export interface AdminSession {
  token: string;
  actor: string;
}

export type Filter = Record<string, string | undefined>;

export function createAdminApi(baseUrl: string, session: AdminSession, onUnauthorized: () => void) {
  const call = async <T>(path: string, options: RequestOptions = {}): Promise<T> => {
    try {
      return await requestJson<T>(baseUrl, `/admin${path}`, {
        ...options,
        headers: {
          authorization: `Bearer ${session.token}`,
          ...(session.actor ? { "x-admin-actor": session.actor } : {}),
        },
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onUnauthorized();
      throw error;
    }
  };
  const id = (value: string) => encodeURIComponent(value);

  return {
    listThirdParties: (status?: ThirdPartyStatus) => call<Page<ThirdParty>>("/third-parties", { query: { status } }),
    getThirdParty: (thirdPartyId: string) => call<ThirdPartyDetail>(`/third-parties/${id(thirdPartyId)}`),
    changeThirdPartyStatus: (thirdPartyId: string, action: ThirdPartyAction, reason?: string) =>
      call<ThirdPartyDetail>(`/third-parties/${id(thirdPartyId)}/${action}`, { method: "POST", body: reason ? { reason } : {} }),
    listConsents: (filter: Filter) => call<Page<Consent>>("/consents", { query: filter }),
    getConsent: (consentId: string) => call<ConsentDetail>(`/consents/${id(consentId)}`),
    revokeConsent: (consentId: string, reason: string) => call<ConsentDetail>(`/consents/${id(consentId)}/revoke`, { method: "POST", body: { reason } }),
    listAccessLog: (filter: Filter) => call<Page<AccessLogEntry>>("/access-log", { query: filter }),
    verifyAccessLog: () => call<ChainVerification>("/access-log/verify"),
    listNotifications: (filter: Filter) => call<Page<ConsentNotification>>("/consent-notifications", { query: filter }),
    retryNotification: (notificationId: string) => call<ConsentNotification>(`/consent-notifications/${id(notificationId)}/retry`, { method: "POST" }),
    listPortabilityRequests: (filter: Filter) => call<Page<PortabilityRequest>>("/portability-requests", { query: filter }),
  };
}

export type AdminApi = ReturnType<typeof createAdminApi>;

export const ACTOR_PATTERN = /^[A-Za-z0-9._@-]{1,64}$/;

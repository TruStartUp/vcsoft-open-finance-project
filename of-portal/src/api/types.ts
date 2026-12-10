export type ThirdPartyStatus = "pending" | "enabled" | "suspended" | "revoked";
export type ThirdPartyAction = "enable" | "suspend" | "revoke";
export type ConsentStatus = "requested" | "active" | "rejected" | "revoked" | "expired" | "suspended";
export type NotificationStatus = "pending" | "delivered" | "failed";
export type PortabilityStatus = "information_delivered" | "rejected";

export interface Jwks {
  keys: Record<string, unknown>[];
}

export interface Application {
  client_id: string;
  client_name: string;
  status: string;
  grant_types: string[];
  redirect_uris: string[];
  scope: string;
  token_endpoint_auth_method: string;
  jwks_uri: string | null;
  jwks: Jwks | null;
  notification_uri: string | null;
  created_at: string;
}

export interface StatusChange {
  from: string | null;
  to: string;
  reason: string | null;
  actor: string;
  occurred_at: string;
}

export interface ThirdParty {
  id: string;
  legal_name: string;
  tax_id: string;
  contact_email: string;
  status: ThirdPartyStatus;
  status_reason: string | null;
  status_changed_at: string;
  created_at: string;
  applications?: Application[];
}

export interface ThirdPartyDetail extends ThirdParty {
  applications: Application[];
  status_history: StatusChange[];
}

export interface Consent {
  consent_id: string;
  status: ConsentStatus;
  purpose: string;
  purpose_description: string;
  data_categories: string[];
  valid_from: string | null;
  expires_at: string;
  status_changed_at: string;
  created_at: string;
  subject_id: string;
  third_party_id: string;
  client_id: string | null;
}

export interface ConsentEvidence {
  captured_at: string;
  channel: string;
  terms_version: string;
  presented: Record<string, unknown>;
  user_agent: string | null;
  ip_address: string | null;
}

export interface ConsentDetail extends Consent {
  grant_id: string | null;
  authorization_details: unknown;
  evidence: ConsentEvidence | null;
  status_history: StatusChange[];
}

export interface AccessLogEntry {
  sequence: string;
  id: string;
  occurred_at: string;
  event_type: string;
  outcome: "allowed" | "denied";
  third_party_id: string | null;
  client_id: string | null;
  consent_id: string | null;
  subject_id: string | null;
  resource: string | null;
  data_categories: string[];
  reason: string | null;
  request_id: string | null;
  details: unknown;
  previous_hash: string | null;
  key_id: string;
  hash: string;
}

export type ChainVerification =
  | { intact: true; checked: number; head: { sequence: string; hash: string } | null }
  | { intact: false; checked: number; broken_at: string; problem: string; expected: string | null; key_id: string | null };

export interface ConsentNotification {
  notification_id: string;
  consent_id: string;
  client_id: string;
  consent_status: string;
  reason: string | null;
  occurred_at: string;
  status: NotificationStatus;
  attempts: number;
  next_attempt_at: string | null;
  last_attempt_at: string | null;
  last_response_status: number | null;
  last_error: string | null;
  delivered_at: string | null;
  created_at: string;
}

export interface PortabilityRequest {
  portability_request_id: string;
  consent_id: string;
  third_party_id: string;
  subject_id: string;
  consumer_loan_id: string;
  status: PortabilityStatus;
  reason: string | null;
  exchange_profile: string;
  request_id: string | null;
  requested_at: string;
}

export interface Page<T> {
  data: T[];
  next_before?: string | null;
  next_after?: string | null;
}

export interface SandboxConsumer {
  document_type: string;
  document_number: string;
  given_names: string;
  family_names: string;
  city: string;
  consumer_loans: number;
  deposit_accounts: number;
}

export interface SandboxConsumers {
  data_source: string;
  data: SandboxConsumer[];
}

export interface RegistrationInput {
  legal_name: string;
  tax_id: string;
  contact_email: string;
  application: {
    client_name: string;
    redirect_uris: string[];
    grant_types: string[];
    jwks?: Jwks;
    jwks_uri?: string;
    notification_uri?: string;
  };
}

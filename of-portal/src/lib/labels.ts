const label = (labels: Record<string, string>, code: string | null | undefined): string => (code ? (labels[code] ?? code) : "");

export const THIRD_PARTY_STATUS_LABELS: Record<string, string> = {
  pending: "Pendiente",
  enabled: "Habilitado",
  suspended: "Suspendido",
  revoked: "Revocado",
};

export const CONSENT_STATUS_LABELS: Record<string, string> = {
  requested: "Solicitada",
  active: "Vigente",
  rejected: "Rechazada",
  revoked: "Revocada",
  expired: "Vencida",
  suspended: "Suspendida",
};

export const NOTIFICATION_STATUS_LABELS: Record<string, string> = {
  pending: "Pendiente",
  delivered: "Entregada",
  failed: "Fallida",
};

export const PORTABILITY_STATUS_LABELS: Record<string, string> = {
  information_delivered: "Información entregada",
  rejected: "Rechazada",
};

export const CATEGORY_LABELS: Record<string, string> = {
  customer_profile: "Datos de identificación y contacto",
  consumer_loans: "Créditos de consumo",
  deposit_accounts: "Cuentas y depósitos",
  consumer_loan_portability: "Portabilidad de crédito de consumo",
};

export const PURPOSE_LABELS: Record<string, string> = {
  credit_portability_assessment: "Estudio de portabilidad de crédito",
  credit_application_assessment: "Estudio de una solicitud de crédito",
  personal_finance_management: "Gestión de finanzas personales",
  account_aggregation: "Vista consolidada de productos",
};

export const CHAIN_PROBLEM_LABELS: Record<string, string> = {
  sequence_gap: "falta un registro en la secuencia",
  previous_hash_mismatch: "el registro no apunta al hash del anterior",
  hash_mismatch: "el contenido del registro no corresponde a su hash",
  checkpoint_hash_mismatch: "el registro no es el que fijó la marca de control",
  truncated_before_checkpoint: "la cadena termina antes de la marca de control",
};

export const ACTION_LABELS: Record<string, string> = {
  enable: "Habilitar",
  suspend: "Suspender",
  revoke: "Revocar",
};

export const thirdPartyStatusLabel = (code: string | null | undefined) => label(THIRD_PARTY_STATUS_LABELS, code);
export const consentStatusLabel = (code: string | null | undefined) => label(CONSENT_STATUS_LABELS, code);
export const notificationStatusLabel = (code: string | null | undefined) => label(NOTIFICATION_STATUS_LABELS, code);
export const portabilityStatusLabel = (code: string | null | undefined) => label(PORTABILITY_STATUS_LABELS, code);
export const categoryLabel = (code: string) => label(CATEGORY_LABELS, code);
export const purposeLabel = (code: string) => label(PURPOSE_LABELS, code);
export const chainProblemLabel = (code: string) => label(CHAIN_PROBLEM_LABELS, code);

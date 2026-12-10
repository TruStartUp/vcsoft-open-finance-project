import type { ConsentStatus } from "../generated/prisma/client.js";
import type { DataCategory } from "../oauth/authorization-details.js";

export const CATEGORY_LABELS: Record<DataCategory, { label: string; description: string }> = {
  customer_profile: {
    label: "Datos de identificación y contacto",
    description: "Nombre, documento de identidad, fecha de nacimiento, correo, celular y ciudad.",
  },
  consumer_loans: {
    label: "Créditos de consumo y sus condiciones",
    description: "Saldo, tasa, plazo, valor de la cuota, cuotas pagadas y fechas de tus créditos de consumo.",
  },
  deposit_accounts: {
    label: "Cuentas y depósitos",
    description: "Tus cuentas de ahorro, corrientes y CDT, con sus saldos y tasas.",
  },
  consumer_loan_portability: {
    label: "Solicitud de portabilidad de tu crédito de consumo",
    description:
      "Permite al tercero pedir, para el crédito que le indiques, el saldo a la fecha, la tasa, el plazo restante, la cuota, la próxima fecha de pago y el estado, con el fin de estudiar su traslado.",
  },
};

export const PURPOSE_LABELS: Record<string, string> = {
  credit_portability_assessment: "Estudio de portabilidad de tu crédito",
  credit_application_assessment: "Estudio de una solicitud de crédito",
  personal_finance_management: "Gestión de tus finanzas personales",
  account_aggregation: "Vista consolidada de tus productos financieros",
};

export const STATUS_LABELS: Record<ConsentStatus, string> = {
  REQUESTED: "Solicitada",
  ACTIVE: "Vigente",
  REJECTED: "Rechazada",
  REVOKED: "Revocada",
  EXPIRED: "Vencida",
  SUSPENDED: "Suspendida",
};

export function purposeLabel(code: string): string {
  return PURPOSE_LABELS[code] ?? "Propósito declarado por el tercero";
}

export function categoryLabel(code: string): { label: string; description: string } {
  return CATEGORY_LABELS[code as DataCategory] ?? { label: code, description: "" };
}

const LONG_DATE = new Intl.DateTimeFormat("es-CO", { dateStyle: "long", timeZone: "America/Bogota" });

export function longDate(value: Date | string): string {
  return LONG_DATE.format(new Date(value));
}

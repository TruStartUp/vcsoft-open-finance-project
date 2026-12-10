import type {
  ConsumerLoan,
  ConsumerLoanProduct,
  ConsumerLoanStatus,
  Customer,
  DepositAccount,
  DepositAccountType,
  Money,
} from "../customer-data-source.js";
import { CITIES, DEPOSIT_PRODUCTS, FEMALE_GIVEN_NAMES, LOAN_PRODUCTS, MALE_GIVEN_NAMES, MOBILE_PREFIXES, SURNAMES } from "./catalog.js";
import { SeededRandom, deterministicId } from "./random.js";

export interface SimulatedDatasetOptions {
  seed: string;
  customers: number;
  referenceDate: string;
}

export interface SimulatedDataset {
  customers: Customer[];
  loans: ConsumerLoan[];
  accounts: DepositAccount[];
}

const DAY_MS = 86_400_000;

export function parseDate(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addMonths(date: Date, months: number): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay)));
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

export function monthlyRateFromAnnualEffective(annualEffectivePercent: number): number {
  return Math.pow(1 + annualEffectivePercent / 100, 1 / 12) - 1;
}

export function installmentFor(principal: number, monthlyRate: number, termMonths: number): number {
  return (principal * monthlyRate) / (1 - Math.pow(1 + monthlyRate, -termMonths));
}

export function balanceAfter(principal: number, monthlyRate: number, installment: number, paid: number): number {
  const growth = Math.pow(1 + monthlyRate, paid);
  return Math.max(0, principal * growth - (installment * (growth - 1)) / monthlyRate);
}

const cop = (amount: number): Money => ({ amount: Math.round(amount).toFixed(2), currency: "COP" });

const asciiFold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");

function documentNumberFor(rng: SeededRandom, documentType: "CC" | "CE", birthYear: number, female: boolean): string {
  if (documentType === "CE") return `${rng.int(1, 9)}${rng.digits(5)}`;
  if (birthYear >= 1985) return `10${rng.int(0, 3)}${rng.digits(7)}`;
  return `${rng.pick(female ? ["51", "52", "41", "43"] : ["79", "80", "19", "71"])}${rng.digits(6)}`;
}

function weightedLoanCount(rng: SeededRandom): number {
  const roll = rng.next();
  if (roll < 0.2) return 0;
  if (roll < 0.65) return 1;
  if (roll < 0.9) return 2;
  return 3;
}

function loanProductFor(rng: SeededRandom): ConsumerLoanProduct {
  const roll = rng.next();
  if (roll < 0.5) return "FREE_INVESTMENT";
  if (roll < 0.8) return "PAYROLL";
  return "VEHICLE";
}

function generateLoan(rng: SeededRandom, seed: string, customerId: string, index: number, reference: Date): ConsumerLoan {
  const product = loanProductFor(rng);
  const spec = LOAN_PRODUCTS[product];
  const principal = rng.int(spec.principal[0] / 100_000, spec.principal[1] / 100_000) * 100_000;
  const termMonths = rng.int(spec.term[0] / 6, spec.term[1] / 6) * 6;
  const rate = Math.round(rng.float(spec.rate[0], spec.rate[1]) * 100) / 100;
  const monthlyRate = monthlyRateFromAnnualEffective(rate);
  const installment = Math.round(installmentFor(principal, monthlyRate, termMonths));

  const statusRoll = rng.next();
  const paidOff = statusRoll < 0.08;
  const elapsedMonths = paidOff ? termMonths + rng.int(1, 24) : rng.int(1, termMonths - 1);
  const disbursement = addDays(addMonths(reference, -elapsedMonths), -rng.int(0, 27));

  let dueCount = 0;
  while (dueCount < termMonths && addMonths(disbursement, dueCount + 1) < reference) dueCount++;
  const status: ConsumerLoanStatus = paidOff ? "PAID_OFF" : statusRoll < 0.18 && dueCount > 0 ? "PAST_DUE" : "CURRENT";

  const installmentsPaid = status === "PAST_DUE" ? dueCount - rng.int(1, Math.min(3, dueCount)) : dueCount;
  const remainingInstallments = termMonths - installmentsPaid;
  const firstUnpaid = addMonths(disbursement, installmentsPaid + 1);
  const daysPastDue = status === "PAST_DUE" ? Math.round((reference.getTime() - firstUnpaid.getTime()) / DAY_MS) : 0;
  const outstanding = status === "PAID_OFF" ? 0 : balanceAfter(principal, monthlyRate, installment, installmentsPaid);

  return {
    id: deterministicId(seed, "loan", customerId, String(index)),
    customerId,
    product,
    productName: spec.name,
    maskedNumber: `****${rng.digits(4)}`,
    originalPrincipal: cop(principal),
    outstandingBalance: cop(outstanding),
    balanceAsOf: isoDate(reference),
    installmentAmount: cop(installment),
    annualEffectiveRate: rate.toFixed(2),
    rateType: "FIXED",
    termMonths,
    installmentsPaid,
    remainingInstallments,
    disbursementDate: isoDate(disbursement),
    nextPaymentDate: remainingInstallments > 0 ? isoDate(firstUnpaid) : null,
    maturityDate: isoDate(addMonths(disbursement, termMonths)),
    status,
    daysPastDue,
  };
}

function generateAccount(
  rng: SeededRandom,
  seed: string,
  customerId: string,
  type: DepositAccountType,
  earliest: Date,
  reference: Date,
): DepositAccount {
  const spanDays = Math.max(1, Math.round((reference.getTime() - earliest.getTime()) / DAY_MS));
  const base = {
    id: deterministicId(seed, "account", customerId, type),
    customerId,
    type,
    productName: DEPOSIT_PRODUCTS[type],
    maskedNumber: `****${rng.digits(4)}`,
    balanceAsOf: isoDate(reference),
  };
  if (type === "TERM_DEPOSIT") {
    const termDays = rng.pick([90, 180, 360, 540]);
    const openedAt = addDays(reference, -rng.int(1, termDays - 1));
    const amount = rng.int(1, 200) * 1_000_000;
    return {
      ...base,
      availableBalance: cop(0),
      ledgerBalance: cop(amount),
      annualEffectiveRate: rng.float(8.5, 11.5).toFixed(2),
      openedAt: isoDate(openedAt),
      maturityDate: isoDate(addDays(openedAt, termDays)),
      status: "ACTIVE",
    };
  }
  const ledger = Math.round(Math.pow(10, type === "SAVINGS" ? rng.float(4.7, 7.4) : rng.float(5, 7.8)));
  const hold = rng.chance(0.1) ? Math.round(ledger * rng.float(0, 0.05)) : 0;
  return {
    ...base,
    availableBalance: cop(ledger - hold),
    ledgerBalance: cop(ledger),
    annualEffectiveRate: null,
    openedAt: isoDate(addDays(earliest, rng.int(0, spanDays))),
    maturityDate: null,
    status: rng.chance(0.1) ? "INACTIVE" : "ACTIVE",
  };
}

export function generateDataset({ seed, customers: count, referenceDate }: SimulatedDatasetOptions): SimulatedDataset {
  const reference = parseDate(referenceDate);
  const customers: Customer[] = [];
  const loans: ConsumerLoan[] = [];
  const accounts: DepositAccount[] = [];
  const documents = new Set<string>();

  for (let i = 0; i < count; i++) {
    const rng = new SeededRandom(`${seed}:customer:${i}`);
    const id = deterministicId(seed, "customer", String(i));
    const female = rng.chance(0.5);
    const givenNames = rng.pick(female ? FEMALE_GIVEN_NAMES : MALE_GIVEN_NAMES);
    const familyNames = `${rng.pick(SURNAMES)} ${rng.pick(SURNAMES)}`;
    const age = rng.int(21, 72);
    const birthDate = addDays(addMonths(reference, -12 * age), -rng.int(0, 364));
    const documentType = rng.chance(0.05) ? "CE" : "CC";
    let documentNumber = documentNumberFor(rng, documentType, birthDate.getUTCFullYear(), female);
    while (documents.has(`${documentType}:${documentNumber}`)) {
      documentNumber = documentNumberFor(rng, documentType, birthDate.getUTCFullYear(), female);
    }
    documents.add(`${documentType}:${documentNumber}`);
    const location = rng.pick(CITIES);

    const adulthood = addMonths(birthDate, 12 * 18);
    const floor = adulthood > parseDate("2000-01-01") ? adulthood : parseDate("2000-01-01");
    const spanDays = Math.max(30, Math.round((reference.getTime() - floor.getTime()) / DAY_MS) - 30);
    let customerSince = addDays(floor, rng.int(0, spanDays));

    const customerLoans = Array.from({ length: weightedLoanCount(rng) }, (_, j) => generateLoan(rng, seed, id, j, reference));
    for (const loan of customerLoans) {
      const disbursed = parseDate(loan.disbursementDate);
      if (disbursed < customerSince) customerSince = disbursed;
    }

    const types: DepositAccountType[] = [];
    if (rng.chance(0.95)) types.push("SAVINGS");
    if (rng.chance(0.25)) types.push("CHECKING");
    if (rng.chance(0.2)) types.push("TERM_DEPOSIT");
    const customerAccounts = types.map((type) => generateAccount(rng, seed, id, type, customerSince, reference));
    for (const account of customerAccounts) {
      const opened = parseDate(account.openedAt);
      if (opened < customerSince) customerSince = opened;
    }

    customers.push({
      id,
      documentType,
      documentNumber,
      givenNames,
      familyNames,
      birthDate: isoDate(birthDate),
      email: `${asciiFold(givenNames.split(" ")[0]!)}.${asciiFold(familyNames.split(" ")[0]!)}${rng.int(1, 99)}@example.com`,
      mobilePhone: `+57${rng.pick(MOBILE_PREFIXES)}${rng.digits(7)}`,
      city: location.city,
      department: location.department,
      customerSince: isoDate(customerSince),
    });
    loans.push(...customerLoans);
    accounts.push(...customerAccounts);
  }

  return { customers, loans, accounts };
}

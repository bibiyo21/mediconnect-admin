/** Payments clinics took at their desks: HMO visits where coverage was not confirmed (7C) and self-pay visits. Amounts are integer centavos. */
import type { components } from '@mediconnect/api-client';
import { ApiError, userMessage } from './api';

export type ClinicPayment = components['schemas']['ClinicPaymentResource'];
export type ClinicPaymentRow = components['schemas']['ClinicPaymentRowResource'];
export type ClinicBalance = components['schemas']['ClinicBalanceResource'];
export type ShortfallReason = NonNullable<ClinicPayment['shortfall_reason']>;
export type VoidReason = NonNullable<ClinicPayment['void_reason']>;
export type View = 'recorded' | 'voided' | 'missing' | 'balance_due';
export type PaymentMethod = NonNullable<ClinicPayment['method']>;

export const PAYMENT_METHODS: Record<PaymentMethod, string> = {
  CASH: 'Cash',
  CARD: 'Card',
  BANK_TRANSFER: 'Bank transfer',
  OTHER: 'Other',
};

export const SHORTFALL_REASONS: Record<ShortfallReason, string> = {
  LEGAL_DISCOUNT: 'Discount required by law',
  CLINIC_DISCOUNT: 'Clinic discount',
  PARTIAL_PAYMENT: 'Part payment',
  NOT_COLLECTED: 'Nothing collected',
};

export const VOID_REASONS: Record<VoidReason, string> = {
  WRONG_AMOUNT: 'Wrong amount',
  WRONG_VISIT: 'Wrong visit',
  CLINIC_REFUNDED: 'The clinic refunded the patient',
  OTHER: 'Other',
};

export const VIEWS: Record<View, { label: string; dates: string; empty: string }> = {
  recorded: { label: 'Recorded', dates: 'Dates are the day the payment was recorded.', empty: 'No recorded payments match these filters.' },
  voided: { label: 'Voided', dates: 'Dates are the day the record was voided.', empty: 'No voided records match these filters.' },
  missing: { label: 'Visits without a record', dates: 'Dates are the day of the visit.', empty: 'No visits need following up for these filters.' },
  balance_due: { label: 'Still to collect', dates: 'Completed self-pay visits. Dates are the day of the visit.', empty: 'No visits with money still to collect match these filters.' },
};

export const MISSING_GROUPS: Record<NonNullable<ClinicPaymentRow['missing_group']>, string> = {
  NOT_RECORDED: 'Payment not recorded',
  NO_CONSENT: 'Patient has not agreed to pay in the app',
  NOT_COMPLETED: 'Visit not closed',
};

/** Roles that hold `payments.view` for all clinics or their own (rbac-permissions.md); the API enforces it. */
export const VIEW_ROLES = ['SUPER_ADMIN', 'ADMIN', 'SUPPORT_AGENT', 'FINANCE_OFFICER', 'CLINIC_MANAGER'];
/** Roles that hold `payments.reconcile` (void a record). */
export const VOID_ROLES = ['SUPER_ADMIN', 'FINANCE_OFFICER'];

/** Pesos as typed ("520" or "520.50") to centavos, without floating-point arithmetic; null when not an amount. */
export function parseAmount(text: string): number | null {
  // A comma only separates thousands: "50,00" is refused, never read as 5,000.00.
  const match = /^(\d{1,3}(?:,\d{3}){1,2}|\d{1,9})(?:\.(\d{1,2}))?$/.exec(text.trim());
  return match ? Number(match[1].replaceAll(',', '')) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : null;
}

/** Why `parseAmount` refused the text. */
export const amountProblem = (text: string) =>
  text.includes(',') ? 'Use a period for centavos, for example 50.00. A comma only separates thousands, as in 1,234.50.' : 'Enter an amount, for example 650.00.';

export const amountText = (centavos: number) => `${Math.floor(centavos / 100)}.${String(centavos % 100).padStart(2, '0')}`;

/** The server's limits on a slip or transaction number (RecordClinicPaymentRequest), after it trims the text. */
export const referenceProblem = (text: string): string | undefined =>
  text.trim() === '' || (text.trim().length <= 64 && /^[A-Za-z0-9 ._\/#-]+$/.test(text.trim()))
    ? undefined
    : 'Use up to 64 letters, numbers, spaces and these signs: . _ / # -';

/** Why a self-pay amount cannot be recorded against what is still to collect; the server's words where it has them. */
export function deskAmountProblem(text: string, rest: number): string | undefined {
  const amount = parseAmount(text);
  if (amount === null) return amountProblem(text);
  if (amount <= 0) return 'Record what was collected.';
  return amount > rest ? 'Record no more than is still due.' : undefined;
}

/** A refused self-pay record. The server's conflict message speaks only of one's own payment, so all three cases are named here. */
export function deskPaymentMessage(error: unknown): string {
  if (error instanceof ApiError && error.reasonCode === 'conflict_of_interest') {
    return 'Someone else must record this payment: the visit is yours or a dependant’s, or you made the booking.';
  }
  return userMessage(error);
}

/** A refusal in the server's words (they name no one); anything else gets the usual safe message. */
export function clinicPaymentMessage(error: unknown): string {
  if (error instanceof ApiError && error.reasonCode === 'conflict_of_interest') return error.message;
  return userMessage(error);
}

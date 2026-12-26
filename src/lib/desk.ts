/**
 * Money at the clinic desk after it was recorded: the lawful discount, money given back and the payment acknowledgement
 * (booking fees increment 14; texts from booking-fees-wording-5.md). Amounts are the server's; this file calculates none.
 */
import type { components } from '@mediconnect/api-client';
import { ApiError, userMessage } from './api';
import { PAYMENT_METHODS } from './clinic-payments';
import { formatMoney } from './refunds';

export type DeskRefund = components['schemas']['ClinicRefundResource'];
export type DeskRefundRow = components['schemas']['ClinicRefundRowResource'];
export type LawfulDiscount = components['schemas']['LawfulDiscountResource'];
export type LawfulDiscountRow = components['schemas']['LawfulDiscountRowResource'];
export type Acknowledgement = components['schemas']['PaymentAcknowledgementResource'];
export type DiscountKind = LawfulDiscount['kind'];
export type DiscountVoidReason = NonNullable<LawfulDiscount['void_reason']>;
export type RefundReason = DeskRefund['reason'];

/** The kind tells age or disability: shown on the visit, the discounts list and the acknowledgement only. */
export const DISCOUNT_KINDS: Record<DiscountKind, string> = {
  SENIOR_CITIZEN: 'Senior citizen',
  PWD: 'Person with disability (PWD)',
};
export const DISCOUNT_NAMES: Record<DiscountKind, string> = {
  SENIOR_CITIZEN: 'Senior citizen discount',
  PWD: 'PWD discount',
};

export const DISCOUNT_VOID_REASONS: Record<DiscountVoidReason, string> = {
  WRONG_AMOUNT: 'Wrong amount',
  WRONG_VISIT: 'Wrong visit',
  OTHER: 'Other reason',
};

export const REFUND_REASONS: Record<RefundReason, string> = {
  OVERCHARGED: 'The patient was charged too much',
  PAID_TWICE: 'The patient paid twice',
  LAWFUL_DISCOUNT: 'A discount was due',
  SERVICE_NOT_GIVEN: 'The service was not given',
  OTHER: 'Other reason',
};

export const REFUND_STATES: Record<DeskRefund['status'], { label: string; tone: 'warning' | 'success' | 'neutral' }> = {
  REQUESTED: { label: 'Waiting for approval', tone: 'warning' },
  APPROVED: { label: 'Approved', tone: 'success' },
  REJECTED: { label: 'Rejected', tone: 'neutral' },
};

export const money = (amount: number, currency: string) => formatMoney({ amount, currency });

export const balanceChangedText = (rest: string) =>
  `Someone else recorded a payment or discount meanwhile. Nothing was saved. Still to collect is now ${rest}.`;

export const isBalanceChanged = (error: unknown) => error instanceof ApiError && error.reasonCode === 'balance_changed';

/** A refused discount or desk refund. The server's words name no one; `userMessage` would hide them behind a 403. */
export function deskMoneyMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.reasonCode === 'already_recorded') return 'A discount is already recorded for this visit.';
    if (error.reasonCode === 'same_person') return 'You asked for this, so someone else must approve it.';
    if (error.reasonCode === 'conflict_of_interest') return error.message;
  }
  return userMessage(error);
}

/** Records with money not yet given back or asked back. Decides only whether a button is offered: no figure is shown from it. */
export function hasMoneyLeft(entry: { id: string; amount_collected: number }, refunds: readonly Pick<DeskRefund, 'clinic_payment_id' | 'amount' | 'status'>[]): boolean {
  return refunds.filter((r) => r.clinic_payment_id === entry.id && r.status !== 'REJECTED').reduce((sum, r) => sum + r.amount, 0) < entry.amount_collected;
}

const ONLINE_METHODS: Record<string, string> = { GCASH: 'GCash', MAYA: 'Maya', CARD_VISA: 'Visa card', CARD_MASTERCARD: 'Mastercard' };

/** How money moved, as the acknowledgement says it; nothing where the server names no method. */
export const methodName = (channel: 'ONLINE' | 'CLINIC', method: string | null): string | null =>
  method === null ? null : (channel === 'ONLINE' ? ONLINE_METHODS : (PAYMENT_METHODS as Record<string, string>))[method] ?? method;

import type { components } from '@mediconnect/api-client';
import { ApiError } from './api';
import { formatMinor } from './reports';

export type Payout = components['schemas']['PayoutResource'];
export type PayoutStatus = Payout['status'];
export type PayoutSummary = components['schemas']['PayoutSummaryResource'];
export type PayoutAccount = components['schemas']['PayoutAccountResource'];
type Tone = 'neutral' | 'success' | 'warning' | 'error' | 'info';

export const STATUS: Record<PayoutStatus, { label: string; tone: Tone }> = {
  DRAFT: { label: 'Waiting for approval', tone: 'warning' },
  APPROVED: { label: 'Approved, transfer not recorded', tone: 'info' },
  PROCESSING: { label: 'Processing', tone: 'info' },
  PAID: { label: 'Recorded as paid', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'error' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
};

export const METHODS: Record<PayoutAccount['method'], string> = { BANK: 'Bank account', EWALLET: 'E-wallet' };

/** Roles that may change payouts. Owner decision 2026-12-09: FINANCE_OFFICER only; SUPER_ADMIN and ADMIN are read-only (payouts.view). The API decides regardless. */
export const PROCESS_ROLES = ['FINANCE_OFFICER'];

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const BANK_REFERENCE = /^[A-Za-z0-9._/-]{6,64}$/;
export const short = (id: string) => id.slice(-6);

export const money = (value: { amount: number; currency: string }) => formatMinor(value.amount, value.currency);

/** Pesos typed as "1500", "1,500.5" or "1500.50" to integer minor units, with no floating point. Commas are thousands separators only: "1500,50" is refused. Null when it is not a plain amount. */
export function parseMinor(input: string): number | null {
  const text = input.trim();
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d{1,2})?$/.test(text)) return null;
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text.replace(/,/g, ''));
  if (!match) return null;
  const minor = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

/** An answer with the API's `reason_code`, which says which payout rule refused (the shared ApiError does not carry it). */
export class PayoutApiError extends ApiError {
  readonly reason: string | null;
  constructor(status: number, body: (Partial<ConstructorParameters<typeof ApiError>[1]> & { reason_code?: string }) | undefined) {
    super(status, body);
    this.reason = body?.reason_code ?? null;
  }
}

/** Like `unwrap`, but keeps `reason_code`. */
export function settle<R extends { data?: unknown; error?: unknown; response: Response }>(result: R): NonNullable<R['data']> extends { data?: infer T } ? T : never {
  if (result.error !== undefined || !result.response.ok) {
    throw new PayoutApiError(result.response.status, result.error as ConstructorParameters<typeof PayoutApiError>[1]);
  }
  return (result.data as { data?: unknown } | undefined)?.data as never;
}

export const reasonOf = (error: unknown): string | null => (error instanceof PayoutApiError ? error.reason : null);
export const statusOf = (error: unknown): number | null => (error instanceof ApiError ? error.status : null);

export type Action = 'create' | 'approve' | 'mark-paid' | 'cancel' | 'set-account' | 'verify';

export interface Failure {
  tone: 'warning' | 'error';
  text: string;
  /** The request was refused for good: the screen should read the data again. */
  stale?: boolean;
}

const VERB: Record<Action, string> = {
  create: 'create this payout', approve: 'approve this payout', 'mark-paid': 'record this payout as paid',
  cancel: 'cancel this payout', 'set-account': 'change this payout account', verify: 'verify this account',
};

/**
 * Explains a refusal in plain words. `retried` means an earlier send of this same request got no answer,
 * so a refusal may have been caused by that earlier send. Server text is only used where it carries no account data.
 */
export function failure(error: unknown, action: Action, retried: boolean): Failure | null {
  if (!(error instanceof ApiError)) return null;
  const { status, code } = error;
  const reason = reasonOf(error);

  if (code === 'IDEMPOTENCY_IN_PROGRESS') return { tone: 'warning', text: 'Your earlier request is still being processed. Wait a moment, then try again.' };
  if (code === 'IDEMPOTENCY_AUTHORITY_CHANGED') {
    return { tone: 'warning', stale: true, text: `Your access changed. Your earlier request to ${VERB[action]} may have gone through. Check the status before doing anything else.` };
  }
  if (status === 403) {
    const earlier = retried ? ' Your earlier request may have gone through, so check the status first.' : '';
    const changed = retried ? '' : ' Nothing was changed.';
    const who: Record<Action, string> = {
      create: 'The payee and people who work at the payee\'s clinic cannot create a payout for them. Or your access changed.',
      approve: 'A second person must approve: not the one who created the payout, not the doctor, and not someone who works at the doctor\'s clinic. Or your access changed.',
      'mark-paid': 'The payee and people who work at the payee\'s clinic cannot record this payout. Or your access changed.',
      cancel: 'The payee and people who work at the payee\'s clinic cannot cancel this payout. Or your access changed.',
      'set-account': 'A payout account needs a different person: not the doctor, and not someone who works at the doctor\'s clinic. Or your access changed.',
      verify: 'A payout account needs a different person: not the one who set it, not the doctor, and not someone who works at the doctor\'s clinic. Or your access changed.',
    };
    return { tone: 'error', stale: true, text: `You cannot ${VERB[action]}. ${who[action]}${changed}${earlier}` };
  }
  if (status === 404) return { tone: 'warning', stale: true, text: 'This was not found. It may have been removed. The page has been read again.' };
  if (code === 'CONCURRENT_MODIFICATION') return { tone: 'warning', text: 'Another change to this payout or doctor was in progress. Nothing was changed. Please try again.' };

  if (status === 409) {
    const after = retried ? ' Your earlier request may be what changed it. Check the status before doing anything else.' : '';
    switch (reason) {
      case 'payout_account_unverified':
        return { tone: 'error', stale: true, text: 'The doctor\'s payout account has not been verified yet. A different finance user must verify it first. Nothing was changed.' };
      case 'payout_account_recent':
        return { tone: 'error', text: 'The payout account was set or changed too recently. No payout can be made to it until the waiting period has passed. Nothing was changed.' };
      case 'no_payout_account':
        return { tone: 'error', stale: true, text: 'The doctor has no payout account. Set one first. Nothing was changed.' };
      case 'payout_account_changed':
        return action === 'verify'
          ? { tone: 'warning', stale: true, text: 'The account was changed after you read it, so nothing was verified. The account has been read again: check the new details before verifying.' }
          : { tone: 'warning', stale: true, text: `${error.message}${after}` };
      case 'open_payout':
        return { tone: 'warning', stale: true, text: error.message };
      case 'payout_status_changed': {
        const now = error.errors.current_status?.[0];
        const label = now && now in STATUS ? STATUS[now as PayoutStatus].label : now;
        return { tone: 'warning', stale: true, text: `This payout changed to ${label ?? 'a different status'}. Review it and try again.${after}` };
      }
      case 'invalid_state':
        return { tone: 'warning', stale: true, text: `This payout can no longer be changed that way: ${error.message} The page has been read again.${after}` };
      default:
        return { tone: 'warning', stale: true, text: `${error.message}${after}` };
    }
  }
  return null;
}

/** Field message for a 422 (below_minimum, exceeds_withdrawable, reference_in_use, account_in_use) or the first message. */
export function fieldMessage(error: unknown, field: string): string | undefined {
  return error instanceof ApiError && error.status === 422 ? error.errors[field]?.[0] : undefined;
}

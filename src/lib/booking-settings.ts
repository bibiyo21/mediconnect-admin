/**
 * A clinic's booking settings (booking fees increment 16): the form, what is sent and the words shown. Money is typed in pesos and sent in
 * centavos; percentages are typed as percentages and sent as basis points. The limits are the API's.
 */
import type { components } from '@mediconnect/api-client';
import { amountText, parseAmount } from './clinic-payments';
import { formatMoney } from './refunds';

export type Settings = components['schemas']['BookingSettingsResource'];
export type Policy = components['schemas']['BookingPolicyResource'];
export type PolicyVersion = components['schemas']['BookingPolicyVersionResource'];
export type PolicyRequest = components['schemas']['UpdateBookingPolicyRequest'];
export type Scope = { type: PolicyRequest['scope_type']; id: string };

export const NO_SETTINGS: Settings = {
  approval_mode: null, pay_at_clinic: null, desk_methods: null, cancellation_rule: null,
  reservation_fee_type: null, reservation_fee_amount: null, reservation_fee_basis_points: null, reservation_fee_deductible: null,
  followup_rule: null, followup_basis_points: null, followup_applies_to: null, followup_scope: null, followup_window_days: null,
  free_cancellation_hours: null,
};

export const DESK_METHODS = { CASH: 'Cash', CARD: 'Card', BANK_TRANSFER: 'Bank transfer', OTHER: 'Other' } as const;

/** A scope as the page shows it: the settings in force, and a change set to start later. */
export type ShownPolicy = Policy & { planned?: { from: string; settings: Settings } };

/**
 * Starts later than now, by the server's clock. The API may date a save a few seconds ahead (two in one second), so, as it does itself,
 * only a start more than a minute away counts.
 */
export const startsLater = (from: string | null, now: number) => from !== null && Date.parse(from) > now + 60_000;

/** The row that bookings read at `now`: the newest of the scope that has started and has not ended. */
export function rowInForce(rows: PolicyVersion[], scopeType: string, scopeId: string, now: number): PolicyVersion | undefined {
  return rows
    .filter((v) => v.scope_type === scopeType && v.scope_id === scopeId && !startsLater(v.effective_from, now) && (v.effective_until === null || Date.parse(v.effective_until) > now))
    .sort((a, b) => Date.parse(b.effective_from) - Date.parse(a.effective_from))[0];
}

/**
 * The list answers with the newest row of a scope even when it starts later. Such a scope shows the row in force instead (nothing set
 * when there is none), with the later one beside it. `history` holds every row of the scope, or all up to its row in force.
 */
export function shownPolicy(policy: Policy, history: PolicyVersion[], now: number): ShownPolicy {
  if (!startsLater(policy.effective_from, now)) return policy;
  const row = rowInForce(history, policy.scope_type, policy.scope_id, now);
  return { ...policy, effective_from: row?.effective_from ?? null, settings: row?.settings ?? NO_SETTINGS, planned: { from: policy.effective_from!, settings: policy.settings } };
}

/** Form values: an empty string is "not set here". */
export interface Draft {
  approval: string;
  payAtClinic: string;
  desk: string[];
  cancel: string;
  feeType: string;
  feeAmount: string;
  feePercent: string;
  followRule: string;
  followPercent: string;
  followApplies: string;
  followScope: string;
  followDays: string;
}

export type DraftErrors = Partial<Record<keyof Draft, string>>;

/** "12.5" to 1250, without floating-point arithmetic; null unless it is from 0.01 to 100 with at most two decimals. */
export function parsePercent(text: string): number | null {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const points = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return points >= 1 && points <= 10_000 ? points : null;
}

export const percentText = (points: number) => amountText(points).replace(/\.?0+$/, '');

export function draftFrom(s: Settings): Draft {
  return {
    approval: s.approval_mode ?? '',
    payAtClinic: s.pay_at_clinic === null ? '' : String(s.pay_at_clinic),
    desk: s.desk_methods ?? [],
    cancel: s.cancellation_rule ?? '',
    feeType: s.reservation_fee_type ?? '',
    feeAmount: s.reservation_fee_amount === null ? '' : amountText(s.reservation_fee_amount),
    feePercent: s.reservation_fee_basis_points === null ? '' : percentText(s.reservation_fee_basis_points),
    followRule: s.followup_rule ?? '',
    followPercent: s.followup_basis_points === null ? '' : percentText(s.followup_basis_points),
    followApplies: s.followup_applies_to ?? '',
    followScope: s.followup_scope ?? '',
    followDays: s.followup_window_days === null ? '' : String(s.followup_window_days),
  };
}

/** The request for the form, or what is wrong with it. A setting that is not set is left out, so it inherits. */
export function toRequest(draft: Draft, scope: Scope, expectedVersion: number): { body?: PolicyRequest; errors?: DraftErrors } {
  const errors: DraftErrors = {};
  const body: PolicyRequest = { scope_type: scope.type, scope_id: scope.id, expected_version: expectedVersion };
  const percent = (field: 'feePercent' | 'followPercent') => {
    const points = parsePercent(draft[field]);
    if (points === null) errors[field] = 'Enter a percentage from 0.01 to 100, with at most two decimals.';
    return points;
  };

  if (draft.approval) body.approval_mode = draft.approval as 'AUTO';
  if (draft.payAtClinic) body.pay_at_clinic = draft.payAtClinic === 'true';
  if (draft.desk.length) body.desk_methods = draft.desk as ('CASH')[];
  if (draft.cancel) body.cancellation_rule = draft.cancel as 'FREE';

  if (draft.feeType) body.reservation_fee_type = draft.feeType as 'NONE';
  if (draft.feeType === 'FIXED' || draft.feeType === 'PERCENT') body.reservation_fee_deductible = true;
  if (draft.feeType === 'FIXED') {
    const centavos = parseAmount(draft.feeAmount);
    if (centavos === null || centavos < 1 || centavos > 100_000_000) errors.feeAmount = 'Enter an amount in pesos from 0.01 to 1,000,000.00, with at most two decimals.';
    else body.reservation_fee_amount = centavos;
  }
  if (draft.feeType === 'PERCENT') body.reservation_fee_basis_points = percent('feePercent');

  if (draft.followRule) body.followup_rule = draft.followRule as 'STANDARD';
  if (draft.followRule === 'REDUCED') body.followup_basis_points = percent('followPercent');
  if (draft.followRule === 'REDUCED' || draft.followRule === 'WAIVED') {
    if (draft.followApplies) body.followup_applies_to = draft.followApplies as 'ANY_SERVICE';
    else errors.followApplies = 'Choose which bookings this applies to.';
    if (draft.followScope) body.followup_scope = draft.followScope as 'DOCTOR';
    else errors.followScope = 'Choose where the earlier visit was.';
    const days = draft.followDays.trim();
    if (days) {
      if (!/^\d{1,4}$/.test(days) || Number(days) < 1 || Number(days) > 3650) errors.followDays = 'Enter a number of days from 1 to 3650, or leave it empty.';
      else body.followup_window_days = Number(days);
    }
  }

  return Object.keys(errors).length ? { errors } : { body };
}

/** The settings as the person thinks of them: what is shown, compared and kept together. */
const GROUPS = {
  approval: { label: 'Booking confirmation', fields: ['approval_mode'], draft: ['approval'] },
  payAtClinic: { label: 'Pay at the clinic', fields: ['pay_at_clinic'], draft: ['payAtClinic'] },
  desk: { label: 'Ways to pay at the desk', fields: ['desk_methods'], draft: ['desk'] },
  cancellation: { label: 'When the patient cancels', fields: ['cancellation_rule', 'free_cancellation_hours'], draft: ['cancel'] },
  fee: { label: 'Reservation fee', fields: ['reservation_fee_type', 'reservation_fee_amount', 'reservation_fee_basis_points', 'reservation_fee_deductible'], draft: ['feeType', 'feeAmount', 'feePercent'] },
  followup: { label: 'Follow-up visits', fields: ['followup_rule', 'followup_basis_points', 'followup_applies_to', 'followup_scope', 'followup_window_days'], draft: ['followRule', 'followPercent', 'followApplies', 'followScope', 'followDays'] },
} as const satisfies Record<string, { label: string; fields: readonly (keyof Settings)[]; draft: readonly (keyof Draft)[] }>;

export type Group = keyof typeof GROUPS;
export const GROUP_KEYS = Object.keys(GROUPS) as Group[];
export const groupLabel = (group: Group) => GROUPS[group].label;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const changedGroups = (before: Settings, after: Settings) => GROUP_KEYS.filter((g) => GROUPS[g].fields.some((f) => !same(before[f], after[f])));

/** The groups of the history's changed setting names. */
export const groupsOf = (names: string[]) => GROUP_KEYS.filter((g) => GROUPS[g].fields.some((f) => names.includes(f)));

/** What a save would carry for a group: fields the choice leaves out do not count. A value the API would refuse is kept as typed. */
function wouldSend(d: Draft, group: Group): unknown {
  switch (group) {
    case 'desk':
      return [...d.desk].sort();
    case 'fee':
      return [d.feeType, d.feeType === 'FIXED' ? parseAmount(d.feeAmount) ?? d.feeAmount : null, d.feeType === 'PERCENT' ? parsePercent(d.feePercent) ?? d.feePercent : null];
    case 'followup': {
      const reduced = d.followRule === 'REDUCED';
      return [d.followRule, reduced ? parsePercent(d.followPercent) ?? d.followPercent : null,
        reduced || d.followRule === 'WAIVED' ? [d.followApplies, d.followScope, d.followDays.trim()] : null];
    }
    default:
      return GROUPS[group].draft.map((f) => d[f]);
  }
}

export const editedGroup = (base: Settings, draft: Draft, group: Group) => !same(wouldSend(draftFrom(base), group), wouldSend(draft, group));

/** The form after a save made somewhere else: what the person changed stays, everything else shows the newly saved value. */
export function rebaseDraft(base: Settings, draft: Draft, latest: Settings): Draft {
  const next = draftFrom(latest);
  for (const group of GROUP_KEYS) {
    if (editedGroup(base, draft, group)) for (const field of GROUPS[group].draft) Object.assign(next, { [field]: draft[field] });
  }
  return next;
}

/** A fee that is not part of the consultation fee. Only a row set by hand can hold one; a save from this screen would make it deductible. */
export const isExtraCharge = (s: Settings) => s.reservation_fee_deductible === false && (s.reservation_fee_type === 'FIXED' || s.reservation_fee_type === 'PERCENT');

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Said with "When the patient cancels": the fee is kept from a patient who does not come, under every rule (design section 6). */
export const NO_SHOW = 'If the patient does not come, the reservation fee is kept, whichever rule is chosen here.';

/** For a location only: a service that leaves the rule unset follows its location, not the platform. The hours are not fixed yet (D-22). */
export const STANDARD_DEADLINE = 'If not set, the standard deadline applies: the reservation fee is returned until a deadline before the visit, and kept after that.';

/** What the form says under the desk methods. Each scope is judged by its own choices: a service cannot see what its location chose. */
export function deskRemark(isMode: boolean, d: Draft): string | null {
  if (d.payAtClinic === 'false') return 'Not used where patients pay online.';
  return isMode && d.payAtClinic === '' && d.desk.length ? 'Only used if patients can pay at the clinic.' : null;
}

export function describeSetting(group: Group, s: Settings, isMode: boolean): string {
  const unset = isMode ? 'Same as the location' : 'Not set (standard)';
  switch (group) {
    case 'approval':
      return s.approval_mode === null ? unset : s.approval_mode === 'MANUAL' ? 'The clinic approves each booking' : 'Confirmed automatically';
    case 'payAtClinic':
      return s.pay_at_clinic === null ? unset : s.pay_at_clinic ? 'Yes, patients can pay at the clinic' : 'No, patients pay online';
    case 'desk': {
      const methods = s.desk_methods?.map((m) => DESK_METHODS[m as keyof typeof DESK_METHODS] ?? m).join(', ');
      if (s.pay_at_clinic === false) return methods ? `${methods} (not used where patients pay online)` : `${unset}, not used where patients pay online`;
      // A service that does not choose may belong to a location where patients pay online.
      return methods && isMode && s.pay_at_clinic === null ? `${methods} (only if patients can pay at the clinic)` : methods ?? unset;
    }
    case 'cancellation':
      if (s.cancellation_rule === null) return unset;
      if (s.cancellation_rule === 'DEADLINE') {
        return s.free_cancellation_hours === null ? 'Free until a deadline before the visit' : `Free until ${plural(s.free_cancellation_hours, 'hour')} before the visit`;
      }
      return s.cancellation_rule === 'NON_REFUNDABLE' ? 'The reservation fee is not returned' : 'The reservation fee is returned';
    case 'fee':
      if (s.reservation_fee_type === null) return unset;
      if (s.reservation_fee_type === 'FIXED') {
        const amount = formatMoney({ amount: s.reservation_fee_amount ?? 0, currency: 'PHP' });
        return `${amount}, ${isExtraCharge(s) ? 'an extra charge set up by MediConnect' : 'part of the consultation fee'}`;
      }
      if (s.reservation_fee_type === 'PERCENT') {
        const share = `${percentText(s.reservation_fee_basis_points ?? 0)}% of the consultation fee`;
        return isExtraCharge(s) ? `${share}, an extra charge set up by MediConnect` : `${share} (not an extra charge)`;
      }
      return 'No reservation fee';
    case 'followup': {
      if (s.followup_rule === null) return unset;
      if (s.followup_rule === 'STANDARD') return 'Same reservation fee as any visit';
      const pays = s.followup_rule === 'WAIVED' ? 'Pays no reservation fee' : `Pays ${percentText(s.followup_basis_points ?? 0)}% of the reservation fee`;
      const visits = s.followup_applies_to === 'ANY_SERVICE' ? 'for any service' : 'for follow-up services';
      const earlier = s.followup_scope === 'CLINIC' ? 'if the patient had a visit with any doctor at this clinic' : 'if the patient had a visit with the same doctor';
      return `${pays}, ${visits}, ${earlier}${s.followup_window_days === null ? '' : `, within ${plural(s.followup_window_days, 'day')}`}`;
    }
  }
}

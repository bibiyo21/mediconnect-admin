/**
 * Example amounts on a clinic's Booking settings (HAG-149): what is asked of the server and how its ways to pay are named.
 * Every amount shown is the server's; nothing is worked out here.
 */
import type { components } from '@mediconnect/api-client';
import { toRequest, type Draft, type DraftErrors, type Scope } from './booking-settings';
import { amountProblem, parseAmount } from './clinic-payments';

export type Example = components['schemas']['BookingPolicyExampleResource'];
export type ExampleRequest = components['schemas']['BookingPolicyExampleRequest'];

/** The API's limit on a sample consultation fee, in centavos. */
const MAX_FEE = 100_000_000;

/** `draft` null: the saved settings. Otherwise the form as a save would send it, or what is wrong with it. */
export function exampleRequest(scope: Scope, fee: string, followUp: boolean, draft: Draft | null): { body?: ExampleRequest; feeError?: string; errors?: DraftErrors } {
  const centavos = parseAmount(fee);
  if (centavos === null || centavos > MAX_FEE) {
    return { feeError: centavos === null ? amountProblem(fee) : 'Enter an amount up to 1,000,000.00.' };
  }
  const body: ExampleRequest = { scope_type: scope.type, scope_id: scope.id, consultation_fee: centavos, ...(followUp ? { follow_up: true } : {}) };
  if (!draft) return { body };
  const form = toRequest(draft, scope, 0);
  if (!form.body) return { errors: form.errors };
  const settings = Object.fromEntries(Object.entries(form.body).filter(([key]) => !['scope_type', 'scope_id', 'expected_version'].includes(key)));
  return { body: { ...body, settings } };
}

/** The API's setting names and the form's fields. */
const FIELDS: Record<string, keyof Draft> = {
  approval_mode: 'approval', pay_at_clinic: 'payAtClinic', desk_methods: 'desk', cancellation_rule: 'cancel',
  reservation_fee_type: 'feeType', reservation_fee_amount: 'feeAmount', reservation_fee_basis_points: 'feePercent',
  followup_rule: 'followRule', followup_basis_points: 'followPercent', followup_applies_to: 'followApplies', followup_scope: 'followScope', followup_window_days: 'followDays',
};

/**
 * The same for a refused save, whose fields come unprefixed. A location or service that cannot be saved from here (`scope_id`) is refused
 * in words written for people, so those are shown.
 */
export function saveRefusal(errors: Record<string, string[]>): { form: DraftErrors; message: string } {
  const form: DraftErrors = {};
  for (const key of Object.keys(errors)) {
    const field = FIELDS[key.split('.')[0]];
    if (field) form[field] = 'MediConnect did not accept this value.';
  }
  return { form, message: errors.scope_id?.[0] ?? 'MediConnect did not accept these settings.' };
}

/**
 * Where the server's refusal of an example (422) belongs: at the form's fields, at the sample fee, or at neither (`other`). Its messages
 * name internal fields and count in centavos, so they are not shown.
 */
export function exampleRefusal(errors: Record<string, string[]>, editing: boolean): { form: DraftErrors; fee?: string; other: boolean } {
  const form: DraftErrors = {};
  let fee: string | undefined;
  let other = Object.keys(errors).length === 0;
  for (const key of Object.keys(errors)) {
    const field = editing && key.startsWith('settings.') ? FIELDS[key.split('.')[1]] : undefined;
    if (key === 'consultation_fee') fee = 'MediConnect did not accept this fee. Check the amount.';
    else if (field) form[field] = 'MediConnect did not accept this value.';
    else other = true;
  }
  return { form, fee, other };
}

const CHOICES: Record<Example['payment_options'][number]['choice'], string> = {
  CLINIC: 'Pay everything at the clinic (not available to patients yet)',
  RESERVATION_FEE: 'Pay the reservation fee online and the rest at the clinic (not available to patients yet)',
  FULL_ONLINE: 'Pay everything online',
};

export const choiceLabel = (choice: keyof typeof CHOICES) => CHOICES[choice];

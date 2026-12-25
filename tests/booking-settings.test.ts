import { describe, expect, it } from 'vitest';
import { changedGroups, deskRemark, describeSetting, draftFrom, editedGroup, NO_SETTINGS, parsePercent, percentText, rebaseDraft, toRequest, rowInForce, shownPolicy, startsLater, type Policy, type PolicyVersion, type Settings } from '@/lib/booking-settings';

/** Clinic booking settings: what is typed, what is sent and what is shown. Synthetic data only. */
const scope = { type: 'CLINIC_LOCATION', id: 'loc1' } as const;
const settings = (over: Partial<Settings> = {}): Settings => ({ ...NO_SETTINGS, ...over });
const sent = (over: Parameters<typeof draftWith>[0], base = settings()) => toRequest(draftWith(over, base), scope, 3);
function draftWith(over: Partial<ReturnType<typeof draftFrom>>, base = settings()) {
  return { ...draftFrom(base), ...over };
}

describe('percentages', () => {
  it.each([['20', 2000], ['12.5', 1250], [' 0.01 ', 1], ['100', 10000], ['100.00', 10000], ['33.33', 3333], ['8.29', 829]])('%s is %i basis points', (text, points) => {
    expect(parsePercent(text)).toBe(points);
  });
  it.each(['', '0', '0.00', '100.01', '101', '12.345', '-1', '1e1', '12,5', '20%', 'abc'])('refuses %j', (text) => {
    expect(parsePercent(text)).toBeNull();
  });
  it('writes basis points back as typed', () => {
    expect([2000, 1250, 1, 10000, 829].map(percentText)).toEqual(['20', '12.5', '0.01', '100', '8.29']);
  });
});

describe('what is sent', () => {
  it('leaves out every setting that is not set', () => {
    expect(sent({})).toEqual({ body: { scope_type: 'CLINIC_LOCATION', scope_id: 'loc1', expected_version: 3 } });
  });

  it('sends a fixed fee in centavos, always deductible', () => {
    expect(sent({ feeType: 'FIXED', feeAmount: '1,234.5' }).body).toMatchObject({ reservation_fee_type: 'FIXED', reservation_fee_amount: 123450, reservation_fee_deductible: true });
    // Cents that floating point would get wrong.
    expect(sent({ feeType: 'FIXED', feeAmount: '1.15' }).body?.reservation_fee_amount).toBe(115);
  });

  it('sends a percentage fee in basis points, and nothing about an amount', () => {
    const { body } = sent({ feeType: 'PERCENT', feePercent: '8.29', feeAmount: 'left over' });
    expect(body).toMatchObject({ reservation_fee_basis_points: 829, reservation_fee_deductible: true });
    expect(body).not.toHaveProperty('reservation_fee_amount');
  });

  it('sends no fee details with "no fee"', () => {
    const { body } = sent({ feeType: 'NONE', feeAmount: '10', feePercent: '10' });
    expect(body).toEqual({ scope_type: 'CLINIC_LOCATION', scope_id: 'loc1', expected_version: 3, reservation_fee_type: 'NONE' });
  });

  it('keeps the limits of the API on a fee', () => {
    expect(sent({ feeType: 'FIXED', feeAmount: '1000000' }).body?.reservation_fee_amount).toBe(100_000_000);
    for (const feeAmount of ['', '0', '1000000.01', '50,00', '1.005']) expect(sent({ feeType: 'FIXED', feeAmount }).errors).toHaveProperty('feeAmount');
    for (const feePercent of ['', '0', '100.5']) expect(sent({ feeType: 'PERCENT', feePercent }).errors).toHaveProperty('feePercent');
  });

  it('asks for every part of a reduced or waived follow-up', () => {
    expect(Object.keys(sent({ followRule: 'REDUCED' }).errors ?? {}).sort()).toEqual(['followApplies', 'followPercent', 'followScope']);
    expect(Object.keys(sent({ followRule: 'WAIVED' }).errors ?? {}).sort()).toEqual(['followApplies', 'followScope']);
    expect(sent({ followRule: 'REDUCED', followPercent: '50', followApplies: 'ANY_SERVICE', followScope: 'DOCTOR', followDays: '30' }).body)
      .toMatchObject({ followup_rule: 'REDUCED', followup_basis_points: 5000, followup_applies_to: 'ANY_SERVICE', followup_scope: 'DOCTOR', followup_window_days: 30 });
    for (const followDays of ['0', '3651', '1.5', 'x']) expect(sent({ followRule: 'WAIVED', followApplies: 'ANY_SERVICE', followScope: 'CLINIC', followDays }).errors).toHaveProperty('followDays');
    expect(sent({ followRule: 'STANDARD', followDays: '30', followScope: 'CLINIC' }).body).toEqual({ scope_type: 'CLINIC_LOCATION', scope_id: 'loc1', expected_version: 3, followup_rule: 'STANDARD' });
  });

  it('sends the desk methods, the payment and approval choices, and never the cancellation hours', () => {
    const row = settings({ cancellation_rule: 'DEADLINE', free_cancellation_hours: 24 });
    const { body } = sent({ approval: 'MANUAL', payAtClinic: 'false', desk: ['CASH', 'CARD'] }, row);
    expect(body).toMatchObject({ approval_mode: 'MANUAL', pay_at_clinic: false, desk_methods: ['CASH', 'CARD'], cancellation_rule: 'DEADLINE' });
    expect(body).not.toHaveProperty('free_cancellation_hours');
  });
});

describe('words', () => {
  const words = (key: Parameters<typeof describeSetting>[0], over: Partial<Settings>, mode = false) => describeSetting(key, settings(over), mode);
  it('says what is not set, per level', () => {
    expect(words('approval', {})).toBe('Not set (standard)');
    expect(words('approval', {}, true)).toBe('Same as the location');
  });
  it('says each rule', () => {
    expect(words('fee', { reservation_fee_type: 'FIXED', reservation_fee_amount: 123450 })).toBe('₱1,234.50, part of the consultation fee');
    expect(words('fee', { reservation_fee_type: 'PERCENT', reservation_fee_basis_points: 1250 })).toBe('12.5% of the consultation fee (not an extra charge)');
    expect(words('cancellation', { cancellation_rule: 'DEADLINE', free_cancellation_hours: 24 })).toBe('Free until 24 hours before the visit');
    expect(words('followup', { followup_rule: 'WAIVED', followup_applies_to: 'FOLLOW_UP_SERVICES', followup_scope: 'CLINIC', followup_window_days: 1 }))
      .toBe('Pays no reservation fee, for follow-up services, if the patient had a visit with any doctor at this clinic, within 1 day');
    expect(words('followup', { followup_rule: 'REDUCED', followup_basis_points: 5000, followup_applies_to: 'ANY_SERVICE', followup_scope: 'DOCTOR' }))
      .toBe('Pays 50% of the reservation fee, for any service, if the patient had a visit with the same doctor');
    expect(words('desk', { desk_methods: ['CASH', 'BANK_TRANSFER'] })).toBe('Cash, Bank transfer');
  });
  it('says that desk methods are not used where patients pay online', () => {
    expect(words('desk', { desk_methods: ['CASH'], pay_at_clinic: false })).toBe('Cash (not used where patients pay online)');
    expect(words('desk', { pay_at_clinic: false })).toBe('Not set (standard), not used where patients pay online');
    expect(words('desk', { desk_methods: ['CASH'], pay_at_clinic: true })).toBe('Cash');
  });
  it('calls a fee that is not deductible an extra charge', () => {
    expect(words('fee', { reservation_fee_type: 'FIXED', reservation_fee_amount: 5000, reservation_fee_deductible: false })).toBe('₱50.00, an extra charge set up by MediConnect');
    expect(words('fee', { reservation_fee_type: 'PERCENT', reservation_fee_basis_points: 1250, reservation_fee_deductible: false })).toBe('12.5% of the consultation fee, an extra charge set up by MediConnect');
  });
});

describe('when someone else saved first', () => {
  const base = settings({ approval_mode: 'AUTO', reservation_fee_type: 'FIXED', reservation_fee_amount: 5000 });
  const latest = settings({ approval_mode: 'MANUAL', pay_at_clinic: true, reservation_fee_type: 'PERCENT', reservation_fee_basis_points: 1000 });

  it('names what changed', () => {
    expect(changedGroups(base, latest)).toEqual(['approval', 'payAtClinic', 'fee']);
  });

  it('does not count as an edit what would be sent the same', () => {
    // Switched to a percentage, something typed there, and switched back.
    for (const draft of [draftWith({ feeAmount: '50', feePercent: '10' }, base), draftWith({ feeAmount: '50.0' }, base)]) {
      expect(editedGroup(base, draft, 'fee')).toBe(false);
      expect(rebaseDraft(base, draft, latest)).toMatchObject({ feeType: 'PERCENT', feePercent: '10', feeAmount: '' });
    }
    const followed = settings({ followup_rule: 'STANDARD' });
    expect(editedGroup(followed, draftWith({ followPercent: '10', followDays: '7', followScope: 'CLINIC' }, followed), 'followup')).toBe(false);
    const desk = settings({ desk_methods: ['CARD', 'CASH'] });
    expect(editedGroup(desk, draftWith({ desk: ['CASH', 'CARD'] }, desk), 'desk')).toBe(false);
  });

  it('still counts a real change, also one the API would refuse', () => {
    for (const feeAmount of ['75', '', 'x']) expect(editedGroup(base, draftWith({ feeAmount }, base), 'fee')).toBe(true);
    expect(editedGroup(base, draftWith({ feeType: 'NONE' }, base), 'fee')).toBe(true);
  });

  it('keeps what the person changed and takes the saved value for the rest, a fee as one', () => {
    const draft = draftWith({ feeAmount: '75' }, base);
    expect(rebaseDraft(base, draft, latest)).toMatchObject({ approval: 'MANUAL', payAtClinic: 'true', feeType: 'FIXED', feeAmount: '75', feePercent: '' });
  });
});

/** Desk methods beside "Pay at the clinic", for every pair of a location and one of its services (verify-clients5 N-3). */
describe('the desk methods line', () => {
  const CASH = 'Cash';
  const CASH_OFF = 'Cash (not used where patients pay online)';
  const STANDARD = 'Not set (standard)';
  const STANDARD_OFF = 'Not set (standard), not used where patients pay online';
  const CARD = 'Card';
  const CARD_OFF = 'Card (not used where patients pay online)';
  const CARD_IF = 'Card (only if patients can pay at the clinic)';
  const SAME = 'Same as the location';
  const SAME_OFF = 'Same as the location, not used where patients pay online';
  const ONLINE = 'Not used where patients pay online.';
  const IF_DESK = 'Only used if patients can pay at the clinic.';
  const PAY = { YES: true, NO: false, UNSET: null };
  type Pay = keyof typeof PAY;

  it.each<[Pay, boolean, Pay, boolean, string, string | null, string, string | null]>([
    // location pay, location methods, service pay, service methods: location summary and form, service summary and form
    ['YES', true, 'YES', true, CASH, null, CARD, null],
    ['YES', true, 'YES', false, CASH, null, SAME, null],
    ['YES', true, 'NO', true, CASH, null, CARD_OFF, ONLINE],
    ['YES', true, 'NO', false, CASH, null, SAME_OFF, ONLINE],
    ['YES', true, 'UNSET', true, CASH, null, CARD_IF, IF_DESK],
    ['YES', true, 'UNSET', false, CASH, null, SAME, null],
    ['YES', false, 'YES', true, STANDARD, null, CARD, null],
    ['YES', false, 'YES', false, STANDARD, null, SAME, null],
    ['YES', false, 'NO', true, STANDARD, null, CARD_OFF, ONLINE],
    ['YES', false, 'NO', false, STANDARD, null, SAME_OFF, ONLINE],
    ['YES', false, 'UNSET', true, STANDARD, null, CARD_IF, IF_DESK],
    ['YES', false, 'UNSET', false, STANDARD, null, SAME, null],
    ['NO', true, 'YES', true, CASH_OFF, ONLINE, CARD, null],
    ['NO', true, 'YES', false, CASH_OFF, ONLINE, SAME, null],
    ['NO', true, 'NO', true, CASH_OFF, ONLINE, CARD_OFF, ONLINE],
    ['NO', true, 'NO', false, CASH_OFF, ONLINE, SAME_OFF, ONLINE],
    ['NO', true, 'UNSET', true, CASH_OFF, ONLINE, CARD_IF, IF_DESK],
    ['NO', true, 'UNSET', false, CASH_OFF, ONLINE, SAME, null],
    ['NO', false, 'YES', true, STANDARD_OFF, ONLINE, CARD, null],
    ['NO', false, 'YES', false, STANDARD_OFF, ONLINE, SAME, null],
    ['NO', false, 'NO', true, STANDARD_OFF, ONLINE, CARD_OFF, ONLINE],
    ['NO', false, 'NO', false, STANDARD_OFF, ONLINE, SAME_OFF, ONLINE],
    ['NO', false, 'UNSET', true, STANDARD_OFF, ONLINE, CARD_IF, IF_DESK],
    ['NO', false, 'UNSET', false, STANDARD_OFF, ONLINE, SAME, null],
    ['UNSET', true, 'YES', true, CASH, null, CARD, null],
    ['UNSET', true, 'YES', false, CASH, null, SAME, null],
    ['UNSET', true, 'NO', true, CASH, null, CARD_OFF, ONLINE],
    ['UNSET', true, 'NO', false, CASH, null, SAME_OFF, ONLINE],
    ['UNSET', true, 'UNSET', true, CASH, null, CARD_IF, IF_DESK],
    ['UNSET', true, 'UNSET', false, CASH, null, SAME, null],
    ['UNSET', false, 'YES', true, STANDARD, null, CARD, null],
    ['UNSET', false, 'YES', false, STANDARD, null, SAME, null],
    ['UNSET', false, 'NO', true, STANDARD, null, CARD_OFF, ONLINE],
    ['UNSET', false, 'NO', false, STANDARD, null, SAME_OFF, ONLINE],
    ['UNSET', false, 'UNSET', true, STANDARD, null, CARD_IF, IF_DESK],
    ['UNSET', false, 'UNSET', false, STANDARD, null, SAME, null],
  ])('location %s, methods %s; service %s, methods %s', (locPay, locHas, svcPay, svcHas, locLine, locNote, svcLine, svcNote) => {
    const location = settings({ pay_at_clinic: PAY[locPay], desk_methods: locHas ? ['CASH'] : null });
    const service = settings({ pay_at_clinic: PAY[svcPay], desk_methods: svcHas ? ['CARD'] : null });
    expect(describeSetting('desk', location, false)).toBe(locLine);
    expect(deskRemark(false, draftFrom(location))).toBe(locNote);
    expect(describeSetting('desk', service, true)).toBe(svcLine);
    expect(deskRemark(true, draftFrom(service))).toBe(svcNote);
    // Methods are never listed without a remark where nobody can pay at the desk.
    if ((PAY[svcPay] ?? PAY[locPay]) === false) expect(svcLine).not.toBe(CARD);
    if (PAY[locPay] === false) expect(locLine).not.toBe(CASH);
  });
});

describe('what is in force when a change is planned', () => {
  const now = Date.parse('2026-12-25T00:00:00Z');
  const row = (effective_from: string, effective_until: string | null = null, over: Partial<PolicyVersion> = {}): PolicyVersion => ({
    scope_type: 'CLINIC_LOCATION', scope_id: 'l1', clinic_location_id: 'l1', version: 1, effective_from, effective_until, changed_by: null, changed: [], settings: { ...NO_SETTINGS, approval_mode: 'MANUAL' }, ...over,
  });

  it('a save dated a few seconds ahead is not a planned change', () => {
    expect(startsLater('2026-12-25T00:00:30Z', now)).toBe(false);
    expect(startsLater('2026-12-25T00:01:01Z', now)).toBe(true);
    expect(startsLater(null, now)).toBe(false);
  });

  it('takes the newest row of the scope that has started and not ended', () => {
    const open = row('2026-01-01T00:00:00Z');
    const ended = row('2026-06-01T00:00:00Z', '2026-07-01T00:00:00Z');
    const later = row('2027-01-01T00:00:00Z');
    const other = row('2026-12-01T00:00:00Z', null, { scope_id: 'l2' });
    const service = row('2026-12-02T00:00:00Z', null, { scope_type: 'SERVICE_MODE' });
    expect(rowInForce([later, service, other, ended, open], 'CLINIC_LOCATION', 'l1', now)).toBe(open);
    // Ending exactly now is ended, as the API reads it.
    expect(rowInForce([row('2026-01-01T00:00:00Z', '2026-12-25T00:00:00Z')], 'CLINIC_LOCATION', 'l1', now)).toBeUndefined();
  });

  it('shows the row in force with the planned one beside it, and leaves any other scope alone', () => {
    const listed: Policy = { scope_type: 'CLINIC_LOCATION', scope_id: 'l1', clinic_location_id: 'l1', version: 2, effective_from: '2027-01-01T00:00:00Z', settings: { ...NO_SETTINGS, approval_mode: 'AUTO' } };
    const shown = shownPolicy(listed, [row('2027-01-01T00:00:00Z'), row('2026-01-01T00:00:00Z')], now);
    expect(shown).toMatchObject({ version: 2, effective_from: '2026-01-01T00:00:00Z', settings: { approval_mode: 'MANUAL' }, planned: { from: '2027-01-01T00:00:00Z', settings: { approval_mode: 'AUTO' } } });
    expect(shownPolicy(listed, [], now)).toMatchObject({ effective_from: null, settings: NO_SETTINGS });
    const current = { ...listed, effective_from: '2026-12-01T00:00:00Z' };
    expect(shownPolicy(current, [], now)).toBe(current);
  });
});

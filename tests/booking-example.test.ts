import { describe, expect, it } from 'vitest';
import { draftFrom, NO_SETTINGS } from '@/lib/booking-settings';
import { choiceLabel, exampleRequest } from '@/lib/booking-example';

/** Example amounts: what is asked. The amounts themselves are only ever the server's. Synthetic data only. */
const scope = { type: 'SERVICE_MODE', id: 'mode1' } as const;
const draft = (over: Partial<ReturnType<typeof draftFrom>> = {}) => ({ ...draftFrom(NO_SETTINGS), ...over });

describe('what is asked', () => {
  it('asks about the saved settings with the sample fee in centavos and no settings', () => {
    expect(exampleRequest(scope, '1,234.5', false, null)).toEqual({ body: { scope_type: 'SERVICE_MODE', scope_id: 'mode1', consultation_fee: 123450 } });
    expect(exampleRequest(scope, '0', true, null)).toEqual({ body: { scope_type: 'SERVICE_MODE', scope_id: 'mode1', consultation_fee: 0, follow_up: true } });
    // Cents that floating point would get wrong.
    expect(exampleRequest(scope, '1.15', false, null).body?.consultation_fee).toBe(115);
  });

  it('asks about unsaved settings as a save would send them, without the scope or version', () => {
    expect(exampleRequest(scope, '650', false, draft({ feeType: 'PERCENT', feePercent: '19.99' })).body).toEqual({
      scope_type: 'SERVICE_MODE', scope_id: 'mode1', consultation_fee: 65000, settings: { reservation_fee_type: 'PERCENT', reservation_fee_basis_points: 1999, reservation_fee_deductible: true },
    });
    // Nothing set on the form is still "not saved": everything inherits.
    expect(exampleRequest(scope, '650', false, draft()).body?.settings).toEqual({});
  });

  it('keeps the limits of the API on the sample fee', () => {
    expect(exampleRequest(scope, '1000000', false, null).body?.consultation_fee).toBe(100_000_000);
    for (const fee of ['', 'abc', '-1', '1000000.01', '50,00', '1.005']) expect(exampleRequest(scope, fee, false, null).feeError).toBeTruthy();
  });

  it('gives back what is wrong with the form and asks nothing', () => {
    const asked = exampleRequest(scope, '650', false, draft({ feeType: 'FIXED' }));
    expect(asked.body).toBeUndefined();
    expect(asked.errors).toHaveProperty('feeAmount');
  });
});

describe('ways to pay', () => {
  it('says which ways bookings do not take yet', () => {
    expect(choiceLabel('FULL_ONLINE')).toBe('Pay everything online');
    expect(choiceLabel('CLINIC')).toContain('not available to patients yet');
    expect(choiceLabel('RESERVATION_FEE')).toContain('not available to patients yet');
  });
});

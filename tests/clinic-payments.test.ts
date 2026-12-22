import { describe, expect, it } from 'vitest';
import { ApiError } from '@mediconnect/api-client';
import { amountProblem, amountText, clinicPaymentMessage, parseAmount } from '@/lib/clinic-payments';

describe('clinic payments', () => {
  it('reads typed pesos as whole centavos, exactly', () => {
    expect(parseAmount('650')).toBe(65_000);
    expect(parseAmount(' 1,234.5 ')).toBe(123_450);
    expect(parseAmount('0.29')).toBe(29);
    expect(parseAmount('0')).toBe(0);
    for (const bad of ['', '-1', '1.234', 'abc', '1e3', '.5', '50,00', '1,50', '12,34.00', ',500']) expect(parseAmount(bad)).toBeNull();
    expect(parseAmount('1,234,567')).toBe(123_456_700);
    expect(amountProblem('50,00')).toContain('Use a period for centavos');
    expect(amountText(65_005)).toBe('650.05');
    expect(parseAmount(amountText(123_450))).toBe(123_450);
  });

  it('shows why a conflict of interest is refused, and nothing else from a 403', () => {
    const refusal = (reason_code: string) => new ApiError(403, { message: 'Someone else must void this record.', reason_code });
    expect(clinicPaymentMessage(refusal('conflict_of_interest'))).toBe('Someone else must void this record.');
    expect(clinicPaymentMessage(refusal('other'))).toBe('You do not have permission to do this.');
  });
});

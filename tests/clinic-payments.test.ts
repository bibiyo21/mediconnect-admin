import { describe, expect, it } from 'vitest';
import { ApiError } from '@mediconnect/api-client';
import { amountProblem, amountText, clinicPaymentMessage, deskAmountProblem, deskPaymentMessage, parseAmount, referenceProblem } from '@/lib/clinic-payments';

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

  it('takes a self-pay amount above nothing and no more than the rest', () => {
    expect(deskAmountProblem('400', 40_000)).toBeUndefined();
    expect(deskAmountProblem('0.01', 40_000)).toBeUndefined();
    expect(deskAmountProblem('0', 40_000)).toBe('Record what was collected.');
    expect(deskAmountProblem('400.01', 40_000)).toBe('Record no more than is still due.');
    expect(deskAmountProblem('', 40_000)).toBe('Enter an amount, for example 650.00.');
  });

  it('holds a slip number to the server pattern and length, after trimming', () => {
    for (const good of ['', '   ', 'OR 12/34-A_b.#9', ` ${'a'.repeat(64)} `]) expect(referenceProblem(good)).toBeUndefined();
    for (const bad of ['a'.repeat(65), 'Juan, flu', 'slip:1', 'ñ', 'a\tb']) expect(referenceProblem(bad)).toContain('Use up to 64');
  });

  it('names all three conflicts of interest for a self-pay record, and keeps the server words for the rest', () => {
    const mine = new ApiError(403, { message: 'Somebody else must record your own payment.', reason_code: 'conflict_of_interest' });
    expect(deskPaymentMessage(mine)).toContain('the visit is yours or a dependant’s, or you made the booking');
    expect(deskPaymentMessage(new ApiError(409, { message: 'Everything due at the clinic is already recorded.', reason_code: 'already_recorded' }))).toBe('Everything due at the clinic is already recorded.');
  });
});

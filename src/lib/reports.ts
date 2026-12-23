import type { components } from '@mediconnect/api-client';
import { formatReported } from './refunds';

export type OperationalReport = components['schemas']['OperationalReportResource'];

/** The API accepts at most this many calendar days, both ends included (Manila time). */
export const MAX_REPORT_DAYS = 92;
/** The default period: the last 30 days, today included. */
export const DEFAULT_REPORT_DAYS = 30;

const TIME_ZONE = 'Asia/Manila';
const DAY_MS = 86_400_000;

export interface Period {
  from: string;
  to: string;
}

export interface PeriodErrors {
  from?: string;
  to?: string;
  form?: string;
}

/** Today's calendar day in Manila, as YYYY-MM-DD. */
export function manilaToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Adds whole calendar days to a YYYY-MM-DD string. Pure calendar arithmetic, so no time zone applies. */
export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export function defaultPeriod(now: Date = new Date()): Period {
  const to = manilaToday(now);
  return { from: addDays(to, -(DEFAULT_REPORT_DAYS - 1)), to };
}

/** Days in the period, both ends included. */
export function inclusiveDays({ from, to }: Period): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** True when the day exists on the calendar (rejects 2026-02-30, which Date.parse would roll forward). */
function isRealDay(day: string): boolean {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}

/** Checks the period before a request is sent. The API checks it again. */
export function validatePeriod({ from, to }: Period): PeriodErrors {
  const errors: PeriodErrors = {};
  if (!DAY_PATTERN.test(from)) errors.from = 'Choose a start day.';
  if (!DAY_PATTERN.test(to)) errors.to = 'Choose an end day.';
  if (errors.from || errors.to) return errors;
  const impossible = [from, to].filter((day) => !isRealDay(day));
  if (impossible.length) return { form: 'That is not a real date, for example 30 February. Check both days.' };
  if (from > to) return { to: 'The end day must be on or after the start day.' };
  if (inclusiveDays({ from, to }) > MAX_REPORT_DAYS) {
    return { form: `A report covers at most ${MAX_REPORT_DAYS} days. Choose a shorter period.` };
  }
  return {};
}

/** A calendar day for display, e.g. "1 Nov 2026". */
export function formatDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return day;
  return new Intl.DateTimeFormat('en-PH', { timeZone: 'UTC', dateStyle: 'medium' }).format(d);
}

/** Amounts are integer minor units (centavos, D-18). This is for display only; no arithmetic is done on it. */
export function formatMinor(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency }).format(amount / 100);
}

/** A money row as the report returns it. `formatted` comes from the backend's shared Money object; older payloads may lack it. */
export interface MoneyRow {
  amount: number;
  currency: string;
  formatted?: string;
}

/** Display string for a report money row: the backend's `formatted` when present, else formatMinor. */
export function formatMoney(row: MoneyRow): string {
  return row.formatted ?? formatMinor(row.amount, row.currency);
}

/** The provider may name no usable currency; then there is nothing to format with, so the number is shown as it is. */
export const outsideAmount = (row: { amount: number; currency: string; formatted: string | null }) => row.formatted ?? formatReported(row);

export const OUTSIDE_BOOKS_NOTE = 'Refunds requested in this period where the payment provider shows money that MediConnect\'s books do not: another return, or a named amount that was not recorded.';
export const BOOKING_NOTE = 'Bookings made in this period, shown in the status each one has now.';
export const CAPTURED_NOTE = 'Gross: payments taken in this period, before any refunds. This is not net revenue. It includes payments that were returned in full.';
export const REFUNDS_NOTE = 'Refunds requested in this period, shown by their state now. A refund can fall in a later period than its payment, and rejected or failed refunds are listed too. This is not net revenue.';
export const CLINIC_PAYMENTS_NOTE = 'Recorded by clinics in this period, voided records left out. MediConnect never held this money, and commission owed on it is not money received.';

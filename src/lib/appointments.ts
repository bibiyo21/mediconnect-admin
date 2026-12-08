import type { components } from '@mediconnect/api-client';

export type Appointment = components['schemas']['AppointmentResource'];
export type AppointmentDetail = components['schemas']['AppointmentDetailResource'];
export type AppointmentStatus = Appointment['status'];
type Tone = 'neutral' | 'success' | 'warning' | 'error' | 'info';

export const APPOINTMENT_STATUS: Record<AppointmentStatus, { label: string; tone: Tone }> = {
  PENDING_PAYMENT: { label: 'Waiting for payment', tone: 'warning' },
  PENDING_CONFIRMATION: { label: 'Waiting for confirmation', tone: 'warning' },
  CONFIRMED: { label: 'Confirmed', tone: 'success' },
  CHECKED_IN: { label: 'Checked in', tone: 'info' },
  IN_PROGRESS: { label: 'In progress', tone: 'info' },
  COMPLETED: { label: 'Completed', tone: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
  EXPIRED: { label: 'Expired', tone: 'neutral' },
  NO_SHOW: { label: 'No-show', tone: 'error' },
  INTERRUPTED: { label: 'Interrupted', tone: 'warning' },
};

export const patientName = (a: Appointment) => `${a.patient.first_name} ${a.patient.last_name}`.trim();

/** YYYY-MM-DD today, in the platform's time zone. */
export const manilaToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

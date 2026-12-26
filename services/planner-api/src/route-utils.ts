import { z } from 'zod';

export const departureTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export function transitDeparture(mode: string, time?: string): string | undefined {
  // Legacy clients omit the transit departure. Record the clock actually requested.
  return mode === 'transit' ? time ?? '09:00' : undefined;
}

export function queryKey(from: string, to: string, mode: string, date: string | null, time?: string): string {
  return JSON.stringify([from, to, mode, date, time ?? null]);
}

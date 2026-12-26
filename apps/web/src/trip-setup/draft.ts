import type { TripRequest } from '@morrow/web-core';

/** Two ways into a new trip: a blank form, or pasting an existing itinerary / ticket. */
export type SetupTab = 'blank' | 'paste';

/**
 * Raw, uncontrolled-free form state. Every optional constraint stays an empty
 * string here, so "untouched" is never confused with a value the user entered.
 */
export type SetupDraft = {
  city: string;
  startDate: string;
  dayCount: string;
  people: string;
  dailyStart: string;
  dailyEnd: string;
  hotel: string;
  hotelCost: string;
  budget: string;
  maxWalk: string;
  maxTransfers: string;
  mustVisit: string;
  preferences: string;
  naturalLanguage: string;
};

export const emptySetupDraft: SetupDraft = {
  city: '', startDate: '', dayCount: '', people: '',
  dailyStart: '', dailyEnd: '', hotel: '', hotelCost: '', budget: '',
  maxWalk: '', maxTransfers: '', mustVisit: '', preferences: '', naturalLanguage: '',
};

/**
 * The rule engine requires a concrete daily window, so an untouched window
 * falls back to this disclosed planning baseline. Every other optional field
 * stays null / empty instead of receiving a synthetic default.
 */
export const PLANNING_DAY_WINDOW = { start: '09:00', end: '18:00' } as const;

export const rhythmPresets = ['慢节奏', '少走路', '博物馆优先'] as const;
export type RhythmPreset = (typeof rhythmPresets)[number];

const tokenSeparator = /[，,、\n]/;
const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Splits a free-form list field into trimmed, non-empty tokens. */
export function splitTokens(value: string): string[] {
  return value.split(tokenSeparator).map((token) => token.trim()).filter(Boolean);
}

export function hasRhythm(draft: SetupDraft, preset: RhythmPreset): boolean {
  return splitTokens(draft.preferences).includes(preset);
}

/** Adds or removes one quick-rhythm tag while keeping any hand-written preference tokens. */
export function toggleRhythm(draft: SetupDraft, preset: RhythmPreset): SetupDraft {
  const tokens = splitTokens(draft.preferences);
  const next = tokens.includes(preset) ? tokens.filter((token) => token !== preset) : [...tokens, preset];
  return { ...draft, preferences: next.join('，') };
}

/**
 * Number of advanced constraints the user has actually set. The nine logical
 * fields are the window pair, hotel, hotel budget, total budget, walking,
 * transfers, must-visit places and the preference / note group.
 */
export function constraintCount(draft: SetupDraft): number {
  const singles = [draft.dailyStart, draft.dailyEnd, draft.hotel, draft.hotelCost, draft.budget, draft.maxWalk, draft.maxTransfers, draft.mustVisit];
  const filled = singles.filter((value) => value.trim() !== '').length;
  return filled + (draft.preferences.trim() || draft.naturalLanguage.trim() ? 1 : 0);
}

export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function numberInRange(value: string, min: number, max: number, integer: boolean): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || (integer && !Number.isInteger(parsed))) return false;
  return parsed >= min && parsed <= max;
}

/** Returns human-readable problems; an empty list means the draft can be submitted. */
export function validateDraft(draft: SetupDraft): string[] {
  const messages: string[] = [];
  if (!draft.city.trim()) messages.push('请填写城市。');
  if (!isCalendarDate(draft.startDate)) messages.push('请选择有效的出发日期。');
  if (!numberInRange(draft.dayCount, 1, 7, true)) messages.push('行程天数请选择 1–7 天。');
  if (!numberInRange(draft.people, 1, 100, true)) messages.push('同行人数请填写 1–100 的整数。');

  const start = draft.dailyStart.trim();
  const end = draft.dailyEnd.trim();
  if (Boolean(start) !== Boolean(end)) messages.push(`每日开始和结束时间请成对填写；都留空时按 ${PLANNING_DAY_WINDOW.start}–${PLANNING_DAY_WINDOW.end} 规划。`);
  else if (start && end) {
    if (!timePattern.test(start) || !timePattern.test(end)) messages.push('每日时间格式应为 HH:MM。');
    else if (start >= end) messages.push('每日结束时间要晚于开始时间。');
  }

  for (const [value, label] of [[draft.budget, '总预算'], [draft.hotelCost, '住宿预算']] as const) {
    if (value.trim() && !numberInRange(value, 0, 10_000_000, false)) messages.push(`${label}请填写 0 以上的数字，或留空表示未设置。`);
  }
  if (draft.maxWalk.trim() && !numberInRange(draft.maxWalk, 0, 200_000, true)) messages.push('最多步行请填写 0–200000 的整数米数，或留空表示未设置。');
  if (draft.maxTransfers.trim() && !numberInRange(draft.maxTransfers, 0, 50, true)) messages.push('最多换乘次数请填写 0–50 的整数，或留空表示未设置。');
  return messages;
}

/** CNY yuan text to integer minor units; empty stays null rather than 0. */
export function minorUnits(value: string): number | null {
  return value.trim() ? Math.round(Number(value) * 100) : null;
}

export type BuildResult = { ok: true; request: TripRequest } | { ok: false; messages: string[] };

export function buildTripRequest(draft: SetupDraft): BuildResult {
  const messages = validateDraft(draft);
  if (messages.length) return { ok: false, messages };
  return {
    ok: true,
    request: {
      city: draft.city.trim(),
      startDate: draft.startDate,
      dayCount: Number(draft.dayCount),
      people: Number(draft.people),
      hotel: draft.hotel.trim() || null,
      hotelCostMinor: minorUnits(draft.hotelCost),
      totalBudgetMinor: minorUnits(draft.budget),
      dailyStart: draft.dailyStart.trim() || PLANNING_DAY_WINDOW.start,
      dailyEnd: draft.dailyEnd.trim() || PLANNING_DAY_WINDOW.end,
      maxWalkMeters: draft.maxWalk.trim() ? Number(draft.maxWalk) : null,
      maxTransfers: draft.maxTransfers.trim() ? Number(draft.maxTransfers) : null,
      mustVisit: [...new Set(splitTokens(draft.mustVisit))],
      preferences: [...new Set(splitTokens(draft.preferences))],
      naturalLanguage: draft.naturalLanguage.trim(),
    },
  };
}

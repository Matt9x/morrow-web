import { DEFAULT_CURRENCY, DEFAULT_TIME_ZONE } from '@morrow/domain';

const supportedCurrencies = new Set(Intl.supportedValuesOf('currency'));
export const isCurrency = (code: string) => supportedCurrencies.has(code);
const definitions = new Map<string, { code: string; minorUnitExponent: number }>();

export function currencyDefinition(code: string) {
  if (!isCurrency(code)) throw new RangeError('Unsupported currency');
  let definition = definitions.get(code);
  if (!definition) {
    const format = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: code });
    definition = Object.freeze({ code, minorUnitExponent: format.resolvedOptions().maximumFractionDigits! });
    definitions.set(code, definition);
  }
  return definition;
}

export const currencyUnit = (currency: string) => currency === DEFAULT_CURRENCY ? '元' : currency;

export function displayMoney(minor: number, currency: string): string {
  const { minorUnitExponent: digits } = currencyDefinition(currency);
  const scale = 10 ** digits;
  const prefix = currency === DEFAULT_CURRENCY ? '¥' : currency + ' ';
  return prefix + (minor / scale).toLocaleString('zh-CN', {
    minimumFractionDigits: minor % scale ? digits : 0, maximumFractionDigits: digits,
  });
}

export function amountText(minor: number | null | undefined, currency: string): string {
  if (minor == null) return '';
  const { minorUnitExponent: digits } = currencyDefinition(currency);
  const text = String(minor).padStart(digits + 1, '0');
  return digits ? text.slice(0, -digits) + '.' + text.slice(-digits) : text;
}

export function parseAmount(input: string, currency: string): number | null | undefined {
  const text = input.trim();
  if (!text) return null;
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  const { minorUnitExponent: digits } = currencyDefinition(currency);
  if (!match || (match[2]?.length ?? 0) > digits) return undefined;
  const minor = Number(match[1] + (match[2] ?? '').padEnd(digits, '0'));
  return Number.isSafeInteger(minor) ? minor : undefined;
}

const clocks = new Map<string, Intl.DateTimeFormat>();
const offsets = new Map<string, Intl.DateTimeFormat>();
export function tripClock(value: string | undefined, timeZone = DEFAULT_TIME_ZONE): string {
  if (!value || !Number.isFinite(Date.parse(value))) return '';
  let clock = clocks.get(timeZone);
  if (!clock) {
    clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    clocks.set(timeZone, clock);
  }
  return clock.format(Date.parse(value));
}

// Resolve a wall clock without using the host zone. Try both sides of a DST
// transition, choosing the earlier occurrence of a fold and rejecting gaps.
export function localInstant(date: string, time: string, timeZone = DEFAULT_TIME_ZONE): string | null {
  const local = `${date}T${time}:00`;
  const wall = Date.parse(local + 'Z');
  if (!Number.isFinite(wall)) return null;
  let format = offsets.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'longOffset' });
    offsets.set(timeZone, format);
  }
  const offset = (ms: number) => format.formatToParts(ms).find(part => part.type === 'timeZoneName')!.value.slice(3) || '+00:00';
  for (const delta of [-86_400_000, 86_400_000]) {
    const suffix = offset(wall + delta);
    const candidate = local + suffix;
    const ms = Date.parse(candidate);
    if (Number.isFinite(ms) && offset(ms) === suffix) return candidate;
  }
  return null;
}

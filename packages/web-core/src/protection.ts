import type { LegacyProtection, Protection, ProtectionInput, ProtectionReason, VisitDetails } from './types.ts';

export const PROTECTION_REASONS: readonly ProtectionReason[] = ['booking', 'transit', 'appointment', 'completed', 'manual'];

/** v1 wrote a bare string; `fixed` meant "time and place are pinned" without a stated cause. */
const LEGACY_REASONS: Record<LegacyProtection, ProtectionReason> = { fixed: 'manual', completed: 'completed' };

/**
 * Reads the canonical object and the v1 string form. Unknown shapes stay unprotected
 * so a malformed row can never silently become a hard anchor.
 */
export function readProtection(value: unknown): Protection | undefined {
  if (typeof value === 'string') {
    const reason = LEGACY_REASONS[value as LegacyProtection];
    return reason ? { locked: true, reason } : undefined;
  }
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as { locked?: unknown; reason?: unknown };
  if (typeof candidate.locked !== 'boolean') return undefined;
  const reason = PROTECTION_REASONS.includes(candidate.reason as ProtectionReason) ? candidate.reason as ProtectionReason : undefined;
  return reason ? { locked: candidate.locked, reason } : { locked: candidate.locked };
}

/** Normalizes any accepted input into the canonical record, or undefined when unlocked. */
export function canonicalProtection(value: ProtectionInput | null | undefined): Protection | undefined {
  const protection = readProtection(value);
  return protection?.locked ? protection : undefined;
}

export function isLocked(value: unknown): boolean {
  return readProtection(value)?.locked === true;
}

/**
 * A locked anchor that still has a live time window needs its departure slot verified;
 * an already completed activity does not.
 */
export function requiresDepartureSlot(value: unknown): boolean {
  const protection = readProtection(value);
  return protection?.locked === true && protection.reason !== 'completed';
}

/** Canonical storage keeps only locked anchors; unlocked activities carry no protection field. */
export function writeProtection(details: VisitDetails, value: ProtectionInput | null | undefined): void {
  const protection = canonicalProtection(value);
  if (protection) details.protection = protection;
  else delete details.protection;
}

/** Rewrites legacy rows in place so every write path emits the canonical shape. */
export function normalizeDocumentProtection<T extends { visitDetails: Record<string, VisitDetails> }>(document: T): T {
  for (const details of Object.values(document.visitDetails)) writeProtection(details, details.protection);
  return document;
}

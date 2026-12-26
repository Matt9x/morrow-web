import type { ValidationResult } from './types.ts';

const repairable = new Set([
  'CONNECTION_TOO_LATE', 'RETURN_AFTER_DAY_END', 'TIME_OVERLAP', 'EVENT_OVERLAP',
  'DAY_CAPACITY_EXCEEDED', 'OUTSIDE_DAY_WINDOW', 'OUTSIDE_OPENING_WINDOW',
  'WALK_LIMIT_EXCEEDED', 'TRANSFER_LIMIT_EXCEEDED',
]);

/** A second proposal may rearrange the trip only when every known conflict is repairable. */
export function canRepairConflict(result: ValidationResult): boolean {
  const violations = result.findings.filter(finding => finding.severity === 'FAIL');
  return result.status === 'CONFLICT' && violations.length > 0 &&
    violations.every(finding => repairable.has(finding.code));
}

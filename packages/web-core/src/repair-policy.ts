import type { ValidationResult } from './types.ts';

const repairable = new Set([
  'CONNECTION_TOO_LATE', 'RETURN_AFTER_DAY_END', 'TIME_OVERLAP', 'EVENT_OVERLAP',
  'DAY_CAPACITY_EXCEEDED', 'OUTSIDE_DAY_WINDOW', 'OUTSIDE_OPENING_WINDOW',
  'WALK_LIMIT_EXCEEDED', 'TRANSFER_LIMIT_EXCEEDED',
  'BUDGET_EXCEEDED', 'MINIMUM_STAY', 'INVALID_VISIT_TIME', 'PROTECTED_ANCHOR_TOUCHED',
  'PROPOSAL_NO_EFFECT',
]);

const repairableRouteUnknown = new Set([
  'ROUTE_COVERAGE_UNKNOWN', 'ROUTE_SLOT_UNKNOWN', 'RETURN_SLOT_UNKNOWN', 'ROUTE_MISSING',
]);

/** A second proposal may rearrange the trip only when every hard violation is repairable. */
export function canRepairConflict(result: ValidationResult): boolean {
  const violations = result.findings.filter(finding => finding.severity === 'FAIL');
  return result.status === 'CONFLICT' && violations.length > 0 &&
    violations.every(finding => repairable.has(finding.code));
}

/** Route-fact gaps are DRAFT/UNKNOWN; they still deserve an automatic lookup/repair pass
 *  even when unrelated UNKNOWN findings (e.g. hotel cost or opening hours) coexist. */
export function canRepairRouteGap(result: ValidationResult): boolean {
  return !result.findings.some(finding => finding.severity === 'FAIL') &&
    result.findings.some(finding => finding.severity === 'UNKNOWN' && repairableRouteUnknown.has(finding.code));
}

export function canRepairSubmission(result: ValidationResult): boolean {
  return canRepairConflict(result) || canRepairRouteGap(result);
}

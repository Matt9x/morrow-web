import { expect, it } from 'vitest';
import { canRepairConflict, canRepairRouteGap, canRepairSubmission, type ValidationFinding } from '../src/index.ts';

const fail = (code: string): ValidationFinding => ({ severity: 'FAIL', code, message: '', entityId: null });
it('only reopens a conflict if every hard violation can be repaired without relaxing a lock', () => {
  const late = fail('CONNECTION_TOO_LATE');
  expect(canRepairConflict({ status: 'CONFLICT', findings: [late, fail('WALK_LIMIT_EXCEEDED')] })).toBe(true);
  expect(canRepairConflict({ status: 'CONFLICT', findings: [late, fail('VISIT_PROTECTED')] })).toBe(false);
  expect(canRepairConflict({ status: 'DRAFT', findings: [{ ...late, severity: 'UNKNOWN' }] })).toBe(false);
  expect(canRepairConflict({ status: 'CONFLICT', findings: [] })).toBe(false);
});

it('repairs route gaps even alongside unrelated UNKNOWN findings, but never alongside FAIL', () => {
  const unknown = (code: string): ValidationFinding => ({ severity: 'UNKNOWN', code, message: '', entityId: null });
  expect(canRepairRouteGap({ status: 'DRAFT', findings: [unknown('ROUTE_COVERAGE_UNKNOWN'), unknown('HOTEL_COST_UNKNOWN'), unknown('OPENING_WINDOW_UNKNOWN')] })).toBe(true);
  expect(canRepairSubmission({ status: 'DRAFT', findings: [unknown('ROUTE_SLOT_UNKNOWN'), unknown('VISIT_COST_UNKNOWN')] })).toBe(true);
  expect(canRepairRouteGap({ status: 'DRAFT', findings: [unknown('HOTEL_COST_UNKNOWN'), unknown('OPENING_WINDOW_UNKNOWN')] })).toBe(false);
  expect(canRepairRouteGap({ status: 'CONFLICT', findings: [unknown('ROUTE_COVERAGE_UNKNOWN'), fail('CONNECTION_TOO_LATE')] })).toBe(false);
});

import { expect, it } from 'vitest';
import { canRepairConflict, type ValidationFinding } from '../src/index.ts';

const fail = (code: string): ValidationFinding => ({ severity: 'FAIL', code, message: '', entityId: null });
it('only reopens a conflict if every hard violation can be repaired without relaxing a lock', () => {
  const late = fail('CONNECTION_TOO_LATE');
  expect(canRepairConflict({ status: 'CONFLICT', findings: [late, fail('WALK_LIMIT_EXCEEDED')] })).toBe(true);
  expect(canRepairConflict({ status: 'CONFLICT', findings: [late, fail('VISIT_PROTECTED')] })).toBe(false);
  expect(canRepairConflict({ status: 'DRAFT', findings: [{ ...late, severity: 'UNKNOWN' }] })).toBe(false);
  expect(canRepairConflict({ status: 'CONFLICT', findings: [] })).toBe(false);
});

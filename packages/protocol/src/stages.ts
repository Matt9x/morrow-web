/** Stop reasons for a streamed planning run.
 *
 *  `unknown` is a first-class member, not a fallback to `manual`. A competitor
 *  implementation maps every unrecognised stop reason onto `manual`, which
 *  tells the user they cancelled when the server actually refused. Keeping
 *  `unknown` visible preserves the distinction between "the user stopped" and
 *  "we do not know why it stopped". */
export type StopReason =
  | 'completed'
  | 'timeout'
  | 'manual'
  | 'system_error'
  | 'server_error'
  | 'network_error'
  | 'unknown';

export const KNOWN_STOP_REASONS: readonly StopReason[] = Object.freeze([
  'completed', 'timeout', 'manual', 'system_error', 'server_error', 'network_error',
]);

/** Map a wire value onto a StopReason. Unrecognised values become `unknown`
 *  rather than being coerced into a known reason. */
export function toStopReason(raw: unknown): StopReason {
  if (typeof raw !== 'string') return 'unknown';
  const normalized = raw.trim().toLowerCase();
  return (KNOWN_STOP_REASONS as readonly string[]).includes(normalized)
    ? normalized as StopReason
    : 'unknown';
}

/** Stages a planning run passes through. `validating` is Morrow-specific: the
 *  independent rule checker runs between generation and the final proposal, and
 *  its verdict is streamed rather than hidden until the end. */
export type PlanningStage =
  | 'understanding'
  | 'retrieving'
  | 'generating'
  | 'validating'
  | 'finalizing';

/** Canonical stage order. The stream must emit stages monotonically in this
 *  order; a stream that goes backwards is malformed. */
export const STAGE_ORDER: readonly PlanningStage[] = Object.freeze([
  'understanding', 'retrieving', 'generating', 'validating', 'finalizing',
]);

export function stageRank(stage: PlanningStage): number {
  const index = STAGE_ORDER.indexOf(stage);
  return index === -1 ? -1 : index;
}

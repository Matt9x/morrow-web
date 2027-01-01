import type { PlanningStage, StopReason } from './stages.ts';
import type { Card } from './cards.ts';

/** A source fact the proposal leaned on, with the freshness that bounds it. */
export type SourceItem = { id: string; kind: 'AMAP_POI' | 'AMAP_ROUTE' | 'USER_DECLARED';
  description: string; retrievedAt: string | null; expiresAt: string | null };

/** Tri-state validation verdict, mirroring the domain rule checker. `UNKNOWN`
 *  means a required hard fact was missing, stale or conflicting; it is never
 *  upgraded to a satisfied state. */
export type ValidationVerdict = 'SATISFIED' | 'VIOLATED' | 'UNKNOWN';

export type ValidationFinding = { code: string; status: 'VIOLATED' | 'UNKNOWN'; placeId?: string };

export type ValidationResult = { status: ValidationVerdict; findings: ValidationFinding[] };

export type TokenUsage = { promptTokens: number; completionTokens: number; totalTokens?: number };

export type RunOutcome = 'proposal_ready' | 'needs_input' | 'conflict' | 'incomplete' | 'cancelled';

/** Canonical planning stream events. Optional runId correlates multiplexed SSE streams;
 *  optional message/details/payload fields carry presentation hints and domain DTOs without
 *  widening the state machine or loosening StreamValidator checks. */
export type StreamEvent =
  | { type: 'stage'; stage: PlanningStage; at: string; runId?: string; status?: string; message?: string }
  | { type: 'token'; text: string; runId?: string }
  | { type: 'tool'; name: string; phase: 'start' | 'result'; runId?: string; ok?: boolean; summary?: string }
  | { type: 'card'; index: number; card: Card; runId?: string; payload?: unknown }
  | { type: 'sources'; items: SourceItem[]; runId?: string }
  | { type: 'validation'; result: ValidationResult; runId?: string; details?: unknown }
  | { type: 'usage'; usage: TokenUsage; runId?: string }
  | { type: 'error'; code: StopReason; runId?: string; errorCode?: string; message?: string }
  | { type: 'done'; reason: StopReason; runId?: string; outcome?: RunOutcome; message?: string; conversationVersion?: number };

export type StreamEventType = StreamEvent['type'];

export const STREAM_EVENT_TYPES: readonly StreamEventType[] = Object.freeze([
  'stage', 'token', 'tool', 'card', 'sources', 'validation', 'usage', 'error', 'done',
]);

/** Terminal events. Nothing may follow a terminal event, and exactly one must
 *  appear: a stream that simply stops is a truncated stream, not a success. */
export const TERMINAL_EVENT_TYPES: readonly StreamEventType[] = Object.freeze(['error', 'done']);

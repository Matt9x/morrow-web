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

export type TokenUsage = { promptTokens: number; completionTokens: number };

export type StreamEvent =
  | { type: 'stage'; stage: PlanningStage; at: string }
  | { type: 'token'; text: string }
  | { type: 'card'; index: number; card: Card }
  | { type: 'sources'; items: SourceItem[] }
  | { type: 'validation'; result: ValidationResult }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'error'; code: StopReason }
  | { type: 'done'; reason: StopReason };

export type StreamEventType = StreamEvent['type'];

export const STREAM_EVENT_TYPES: readonly StreamEventType[] = Object.freeze([
  'stage', 'token', 'card', 'sources', 'validation', 'usage', 'error', 'done',
]);

/** Terminal events. Nothing may follow a terminal event, and exactly one must
 *  appear: a stream that simply stops is a truncated stream, not a success. */
export const TERMINAL_EVENT_TYPES: readonly StreamEventType[] = Object.freeze(['error', 'done']);

import type { StreamEvent, StreamEventType } from './events.ts';
import { TERMINAL_EVENT_TYPES } from './events.ts';
import type { PlanningStage } from './stages.ts';
import { stageRank } from './stages.ts';
import { cardKindFromTypeId } from './cards.ts';

export type StreamViolation =
  | 'MALFORMED_EVENT'
  | 'UNKNOWN_EVENT_TYPE'
  | 'EVENT_AFTER_TERMINAL'
  | 'MISSING_TERMINAL'
  | 'STAGE_OUT_OF_ORDER'
  | 'CARD_INDEX_NOT_MONOTONIC'
  | 'UNKNOWN_CARD_KIND';

export class StreamProtocolError extends Error {
  readonly violation: StreamViolation;
  constructor(violation: StreamViolation, message: string) {
    super(message);
    this.name = 'StreamProtocolError';
    this.violation = violation;
  }
}

/** Incremental validator for a planning event stream.
 *
 *  Streams are validated as they arrive rather than after the fact, because the
 *  consumer renders each event immediately. Catching an out-of-order stage or a
 *  card after `done` at arrival time means the UI never paints a state it will
 *  have to retract. */
export class StreamValidator {
  private terminal: StreamEventType | null = null;
  private lastStageRank = -1;
  private nextCardIndex = 0;
  private eventCount = 0;

  get sawTerminal(): boolean { return this.terminal !== null; }
  get count(): number { return this.eventCount; }

  /** Validate one event. Throws StreamProtocolError on the first violation. */
  accept(event: unknown): StreamEvent {
    if (typeof event !== 'object' || event === null || Array.isArray(event)) {
      throw new StreamProtocolError('MALFORMED_EVENT', 'event must be an object');
    }
    const candidate = event as { type?: unknown };
    if (typeof candidate.type !== 'string') {
      throw new StreamProtocolError('MALFORMED_EVENT', 'event must carry a string type');
    }
    if (this.terminal !== null) {
      throw new StreamProtocolError('EVENT_AFTER_TERMINAL', `received ${candidate.type} after ${this.terminal}`);
    }
    this.eventCount += 1;

    if ('runId' in candidate && candidate.runId !== undefined && typeof candidate.runId !== 'string') {
      throw new StreamProtocolError('MALFORMED_EVENT', 'runId must be a string when present');
    }
    switch (candidate.type) {
      case 'stage': {
        const stage = (event as { stage?: unknown }).stage;
        const rank = typeof stage === 'string' ? stageRank(stage as PlanningStage) : -1;
        if (rank === -1) throw new StreamProtocolError('MALFORMED_EVENT', 'stage event requires a known stage');
        if (rank < this.lastStageRank) {
          throw new StreamProtocolError('STAGE_OUT_OF_ORDER', `stage ${String(stage)} arrived after a later stage`);
        }
        this.lastStageRank = rank;
        break;
      }
      case 'card': {
        const index = (event as { index?: unknown }).index;
        if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) {
          throw new StreamProtocolError('MALFORMED_EVENT', 'card event requires a non-negative integer index');
        }
        if (index !== this.nextCardIndex) {
          throw new StreamProtocolError('CARD_INDEX_NOT_MONOTONIC', `expected card index ${this.nextCardIndex}, received ${index}`);
        }
        const card = (event as { card?: unknown }).card;
        if (typeof card !== 'object' || card === null || typeof (card as { kind?: unknown }).kind !== 'string') {
          throw new StreamProtocolError('MALFORMED_EVENT', 'card event requires a card with a kind');
        }
        const kind = (card as { kind: string }).kind;
        // Round-trip through the wire id: a kind that cannot be encoded is not a
        // kind this protocol defines.
        const id = { text: 101, plan: 201, place: 202, question: 401, choices: 402, loading: 501 }[kind];
        if (id === undefined || cardKindFromTypeId(id) === undefined) {
          throw new StreamProtocolError('UNKNOWN_CARD_KIND', `unknown card kind ${kind}`);
        }
        this.nextCardIndex += 1;
        break;
      }
      case 'done':
      case 'error':
        this.terminal = candidate.type;
        break;
      case 'tool': {
        const tool = event as { name?: unknown; phase?: unknown };
        if (typeof tool.name !== 'string' || !tool.name) {
          throw new StreamProtocolError('MALFORMED_EVENT', 'tool event requires a name');
        }
        if (tool.phase !== 'start' && tool.phase !== 'result') {
          throw new StreamProtocolError('MALFORMED_EVENT', 'tool event phase must be start or result');
        }
        break;
      }
      case 'token':
      case 'sources':
      case 'validation':
      case 'usage':
        break;
      default:
        throw new StreamProtocolError('UNKNOWN_EVENT_TYPE', `unknown event type ${candidate.type}`);
    }
    return event as StreamEvent;
  }

  /** Assert the stream ended properly. Call after the source is exhausted. */
  finish(): void {
    if (this.terminal === null) {
      throw new StreamProtocolError('MISSING_TERMINAL', 'stream ended without a terminal event');
    }
  }
}

/** Validate a complete in-memory stream. Convenience wrapper for tests and for
 *  consumers that buffer before rendering. */
export function validateStream(events: readonly unknown[]): StreamEvent[] {
  const validator = new StreamValidator();
  const accepted: StreamEvent[] = [];
  for (const event of events) accepted.push(validator.accept(event));
  validator.finish();
  return accepted;
}

/** True when the stream terminated with an error event rather than done. */
export function streamEndedWithError(events: readonly StreamEvent[]): boolean {
  const last = events.at(-1);
  return last !== undefined && last.type === 'error';
}

export { TERMINAL_EVENT_TYPES };

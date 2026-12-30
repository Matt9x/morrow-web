import { z } from 'zod';
import type { LanguageModelUsage } from 'ai';
import type { RouteMode, WeatherSummary } from '@morrow/amap';
import type { PlaceCandidate, PlanProposal, RouteFact, TripDocument, ValidationResult } from '@morrow/web-core';

export type ConversationMessage = { role: 'user' | 'assistant'; content: string };
export type Clarification = { question: string; choices: string[]; multi: boolean };
export type ToolTraceEntry = { step: number; tool: string; args: unknown; result?: unknown; error?: string; durationMs: number; at: string };

export type PlannerEngineEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string; phase: 'start' | 'result'; ok?: boolean }
  | { type: 'clarification'; question: string; choices: string[]; multi: boolean }
  | { type: 'status'; status: 'first_proposal_rejected' | 'repair_lookup' | 'repair_finished'; message: string };

export type PlannerInput = {
  document: TripDocument; prompt: string; mode: 'generate' | 'adjust'; places: Map<string, PlaceCandidate>;
  routes: Map<string, RouteFact>; signal: AbortSignal;
  history?: ConversationMessage[];
  onStatus?: (status: 'first_proposal_rejected' | 'repair_lookup' | 'repair_finished', message: string) => void;
  onEvent?: (event: PlannerEngineEvent) => void;
  searchPlaces: (city: string, query: string, signal: AbortSignal) => Promise<PlaceCandidate[]>;
  estimateRoutes: (from: PlaceCandidate, to: PlaceCandidate, mode: RouteMode, date: string, signal: AbortSignal, departureTime?: string) => Promise<RouteFact[]>;
  searchNearby?: (city: string, center: PlaceCandidate, radiusMeters: number, query: string, signal: AbortSignal) => Promise<PlaceCandidate[]>;
  getPlaceDetails?: (place: PlaceCandidate, signal: AbortSignal) => Promise<PlaceCandidate>;
  getWeather?: (city: string, signal: AbortSignal) => Promise<WeatherSummary>;
  /** Optional verified destination profile source (e.g. user-supplied city fact sheets or frozen eval sandbox). */
  getCityProfile?: (city: string) => Promise<{ totalGroupCostMinor: number | null; maxDailyWalkMeters: number | null; note?: string } | null>;
  /** False when caller has no map transport configured; avoids burning a repair turn on unfixable route gaps. */
  hasMapProvider?: boolean;
};

export type PlannerStream = {
  onText: (text: string) => void;
  onTool: (name: string, phase?: 'start' | 'result', ok?: boolean) => void;
};

export type PlannerResult = {
  proposal: PlanProposal; validation: ValidationResult; usage?: LanguageModelUsage;
  alternatives: Array<{ proposal: PlanProposal; validation: ValidationResult }>;
  clarifications: Clarification[]; reply: string; trace: ToolTraceEntry[];
};

export type PlannerOptions = {
  apiKey: string; baseURL: string; modelId?: string; fetch?: typeof fetch;
  maxRetries?: number; maxSteps?: Partial<Record<'generate' | 'adjust', number>>; repairSteps?: number;
  now?: () => number;
};

const visitCandidate = {
  placeId: z.string().min(1).describe('Must be a place id returned by a place search or present in the trip context.'),
  title: z.string().min(1).max(200),
  timing: z.object({ arrival: z.string(), depart: z.string() }).strict().nullable()
    .describe('Local HH:MM or RFC3339 instants. HH:MM is converted using the day date and trip time zone.'),
  minimumStayMinutes: z.number().int().nonnegative().nullable(),
  // costMinor, openingWindow and internalWalkMeters are intentionally ABSENT: model can never self-report them.
  // Program writes only retrieved AMap cost/opening facts or preserves user-verified values already on the document.
};

export const candidateChange = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('addVisit'), dayId: z.string().min(1), atIndex: z.number().int().nonnegative().optional(), ...visitCandidate }).strict(),
  z.object({ kind: z.literal('replaceVisit'), visitId: z.string().min(1), ...visitCandidate }).strict(),
  z.object({ kind: z.literal('updateVisit'), visitId: z.string().min(1), title: z.string().min(1).max(200).optional(),
    timing: z.object({ arrival: z.string(), depart: z.string() }).strict().nullable().optional(),
    minimumStayMinutes: z.number().int().nonnegative().nullable().optional() }).strict(),
  z.object({ kind: z.literal('removeVisit'), visitId: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('moveVisit'), visitId: z.string().min(1), targetDayId: z.string().min(1), atIndex: z.number().int().nonnegative().optional() }).strict(),
  z.object({ kind: z.literal('setAnchor'), dayId: z.string().min(1), placeId: z.string().min(1).nullable(),
    endPlaceId: z.string().min(1).nullable().optional()
      .describe('Optional return anchor id. Omit to KEEP the existing day endAnchor unchanged; never inferred from placeId.') }).strict(),
  z.object({ kind: z.literal('replaceDayRoutes'), dayId: z.string().min(1), routeKeys: z.array(z.string()) }).strict()
    .describe('Optional manual route override. Prefer omitting it: route legs are completed deterministically.'),
]);

export const SubmitSchema = z.object({
  summary: z.string().min(1).max(1200),
  changes: z.array(candidateChange).min(1).max(40),
  routeSourceKeys: z.array(z.string()).max(100).default([]).describe('Optional additional cited route keys. Used route legs are cited automatically.'),
}).strict();

export type CandidateChangeInput = z.infer<typeof candidateChange>;
export type Checked = { proposal: PlanProposal; validation: ValidationResult; document?: TripDocument };
export type PlannerRunState = {
  final?: Checked; rejected?: Checked; rejectedStep: number; step: number; submissions: number;
  lookupReported: boolean; explored: Checked[]; toolTrace: ToolTraceEntry[]; text: string[];
};

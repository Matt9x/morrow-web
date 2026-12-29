/** Card payloads a planning stream can emit.
 *
 *  Deliberately small: six kinds cover the R1/R2 manual loop. The competitor
 *  protocols carry twenty-plus kinds because they also model ticketing, taxis and
 *  order settlement, none of which Morrow needs yet. Adding kinds later is cheap
 *  because the numeric ids are segmented; removing them is not, which is why this
 *  starts narrow. */
export type TextCard = { kind: 'text'; body: string };

export type PlanCard = { kind: 'plan'; proposalId: string; days: PlanCardDay[];
  summary?: string; validationStatus?: 'FEASIBLE' | 'DRAFT' | 'CONFLICT' };

export type PlanCardDay = { dayId: string; date: string; visits: PlanCardVisit[] };

export type PlanCardVisit = { visitId: string; placeId: string; title: string;
  arrival: string | null; depart: string | null };

export type PlaceCard = { kind: 'place'; placeId: string; name: string;
  latitude: number | null; longitude: number | null; crs: 'WGS84' | 'GCJ-02' | 'BD-09' | null };

export type QuestionCard = { kind: 'question'; prompt: string; options: string[] };

export type ChoicesCard = { kind: 'choices'; prompt: string; options: string[]; multi: boolean };

export type LoadingCard = { kind: 'loading'; message: string };

export type Card = TextCard | PlanCard | PlaceCard | QuestionCard | ChoicesCard | LoadingCard;

/** Numeric wire ids, segmented by domain so a later addition never renumbers an
 *  existing kind. Segments: 1xx presentation, 2xx planning, 4xx interaction,
 *  5xx lifecycle. A competitor shipped an out-of-range id (1001) after running
 *  out of contiguous numbers, which is exactly what segmentation prevents. */
export const CARD_TYPE_IDS = Object.freeze({
  TEXT: 101,
  PLAN: 201,
  PLACE: 202,
  QUESTION: 401,
  CHOICES: 402,
  LOADING: 501,
} as const);

export type CardKind = Card['kind'];

const KIND_TO_ID: Readonly<Record<CardKind, number>> = Object.freeze({
  text: CARD_TYPE_IDS.TEXT,
  plan: CARD_TYPE_IDS.PLAN,
  place: CARD_TYPE_IDS.PLACE,
  question: CARD_TYPE_IDS.QUESTION,
  choices: CARD_TYPE_IDS.CHOICES,
  loading: CARD_TYPE_IDS.LOADING,
});

const ID_TO_KIND: Readonly<Record<number, CardKind>> = Object.freeze(
  Object.fromEntries(Object.entries(KIND_TO_ID).map(([kind, id]) => [id, kind as CardKind])) as Record<number, CardKind>,
);

export function cardTypeId(card: Card): number {
  return KIND_TO_ID[card.kind];
}

/** Reverse lookup. An unknown id returns undefined so callers must decide; it is
 *  never mapped to a default kind. */
export function cardKindFromTypeId(id: number): CardKind | undefined {
  return ID_TO_KIND[id];
}

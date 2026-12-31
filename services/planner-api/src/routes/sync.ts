import type Fastify from 'fastify';
import { evaluateCommand, type ManualCommand, type StoredOperation } from '@morrow/domain';
import { TripDocumentSchema, type TripDocument } from '@morrow/web-core';
import { z } from 'zod';
import type { PlannerStorage } from '../storage.ts';
import { canEdit, domainContext, mergePrivateFields, projectForActor, resolveCallerActor } from '../sync-projection.ts';
import { conversationMessageSchema, defaultSessionActorId, errorReply, type Session } from '../security.ts';

type SyncRoutesOptions = {
  authorize: (req: any, reply: any, requireCsrf?: boolean) => { id: string; session: Session } | null;
  storage: PlannerStorage;
  now: () => number;
};

export function registerSyncRoutes(app: ReturnType<typeof Fastify>, opts: SyncRoutesOptions): void {
  const { authorize, storage, now } = opts;

  // ---------- Cross-device trip & conversation sync (SQLite + domain CAS + private view isolation) ----------

  function conversationAccess(session: Session, conversationId: string, requireEdit: boolean): boolean {
    const stored = storage.getTrip(session.ownerScope, conversationId);
    if (!stored) return session.actorId === defaultSessionActorId(session.ownerScope);
    const actorId = resolveCallerActor(stored, session);
    if (!actorId) return false;
    return !requireEdit || canEdit(stored, actorId);
  }

  const memberKey = (members: TripDocument['core']['trip']['members']) =>
    JSON.stringify([...members].sort((a, b) => a.actorId.localeCompare(b.actorId)));

  app.get('/api/sync/trips', async (req: any, reply: any) => {
    const auth = authorize(req, reply, false); if (!auth) return;
    const documents: TripDocument[] = [];
    for (const stored of storage.listTrips(auth.session.ownerScope)) {
      const actorId = resolveCallerActor(stored, auth.session);
      if (!actorId) continue;
      try { documents.push(projectForActor(stored, actorId)); } catch { /* skip unreadable/non-member */ }
    }
    return { trips: documents };
  });

  app.get('/api/sync/trips/:id', async (req: any, reply: any) => {
    const auth = authorize(req, reply, false); if (!auth) return;
    const stored = storage.getTrip(auth.session.ownerScope, String(req.params.id));
    if (!stored) return errorReply(reply, 404, 'TRIP_NOT_FOUND', 'Trip not found.');
    const actorId = resolveCallerActor(stored, auth.session);
    if (!actorId) return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Not a member of this trip.');
    try { return { document: projectForActor(stored, actorId), revision: stored.revision, planningVersion: stored.planningVersion }; }
    catch { return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Not a member of this trip.'); }
  });

  app.put('/api/sync/trips/:id', async (req: any, reply: any) => {
    const auth = authorize(req, reply); if (!auth) return;
    const parsed = TripDocumentSchema.safeParse(req.body?.document);
    if (!parsed.success || parsed.data.id !== req.params.id) return errorReply(reply, 400, 'INVALID_DOCUMENT', 'The trip document is invalid.');
    const expectedRevision = req.body.expectedRevision === undefined || req.body.expectedRevision === null ? null : Number(req.body.expectedRevision);
    if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) return errorReply(reply, 400, 'INVALID_REVISION', 'expectedRevision must be an integer.');
    const expectedPlanningVersion = req.body.expectedPlanningVersion === undefined ? undefined : Number(req.body.expectedPlanningVersion);
    const incoming = parsed.data as TripDocument;
    const existing = storage.getTrip(auth.session.ownerScope, incoming.id);

    let documentToSave = incoming;
    let ledger: StoredOperation[] = [];
    let actorId: string | null;
    if (existing) {
      actorId = resolveCallerActor(existing, auth.session);
      if (!actorId || !canEdit(existing, actorId)) return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Only owners and editors can update a shared trip.');
      if (incoming.core.trip.creatorId !== existing.document.core.trip.creatorId)
        return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Trip creatorId cannot be changed.');
      const caller = existing.document.core.trip.members.find(member => member.actorId === actorId && member.active);
      if (caller?.role !== 'owner') {
        const existingTrip = existing.document.core.trip;
        const incomingTrip = incoming.core.trip;
        if (incomingTrip.ownerId !== existingTrip.ownerId ||
            incomingTrip.membershipVersion !== existingTrip.membershipVersion ||
            incomingTrip.id !== existingTrip.id ||
            memberKey(incomingTrip.members) !== memberKey(existingTrip.members))
          return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Only the trip owner can change ownership, members, or membership version.');
      }
      try { documentToSave = mergePrivateFields(existing.document, incoming, actorId); }
      catch { return errorReply(reply, 400, 'INVALID_DOCUMENT', 'Merged trip document is invalid.'); }
      ledger = existing.ledger;
    } else {
      actorId = resolveCallerActor({ tripId: incoming.id, ownerScope: auth.session.ownerScope, actorId: '', document: incoming, ledger: [], revision: 0, planningVersion: incoming.core.trip.planningVersion, updatedAt: now() }, auth.session);
      if (!actorId) return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Session actor is not the trip creator.');
      const creatorMember = incoming.core.trip.members.find(m => m.actorId === actorId && m.active);
      if (incoming.core.trip.creatorId !== actorId || !creatorMember || creatorMember.role !== 'owner')
        return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Only the creator (an active owner) can initially upload a trip.');
      try { documentToSave = mergePrivateFields(incoming, incoming, actorId); }
      catch { return errorReply(reply, 400, 'INVALID_DOCUMENT', 'Trip document is invalid.'); }
    }
    const nextDoc: TripDocument = { ...documentToSave, updatedAt: new Date(now()).toISOString() };
    const stored = storage.saveTrip({
      tripId: incoming.id, ownerScope: auth.session.ownerScope, actorId: existing?.actorId ?? actorId, document: nextDoc, ledger,
      revision: existing?.revision ?? 0, planningVersion: nextDoc.core.trip.planningVersion, updatedAt: now(),
    }, expectedRevision, expectedPlanningVersion);
    if (!stored.ok) return errorReply(reply, 409, 'STALE_REVISION', 'Trip changed on another device; pull and retry.', { currentRevision: stored.currentRevision });
    return { document: projectForActor(stored.trip, actorId), revision: stored.trip.revision, planningVersion: stored.trip.planningVersion };
  });

  app.post('/api/sync/trips/:id/commands', async (req: any, reply: any) => {
    const auth = authorize(req, reply); if (!auth) return;
    const stored = storage.getTrip(auth.session.ownerScope, String(req.params.id));
    if (!stored) return errorReply(reply, 404, 'TRIP_NOT_FOUND', 'Trip not found.');
    if (!req.body?.command || typeof req.body.command !== 'object') return errorReply(reply, 400, 'INVALID_COMMAND', 'Provide a domain command.');

    const actorId = resolveCallerActor(stored, auth.session);
    if (!actorId) return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Not a member of this trip.');
    const result = evaluateCommand(stored.document.core, req.body.command as ManualCommand, domainContext(stored.document, stored.ledger, actorId));
    if (result.status === 'REJECTED') {
      const status = result.code === 'NOT_AUTHORIZED' ? 403 : result.code === 'INVALID_INPUT' || result.code === 'CURRENCY_UNKNOWN' ? 400 : 409;
      return errorReply(reply, status, result.code, `Domain command rejected: ${result.code}`, { domainCode: result.code, currentRevision: stored.revision });
    }
    if (result.status === 'REPLAY') {
      return { document: projectForActor(stored, actorId), receipt: result.receipt, replayed: true, revision: stored.revision, planningVersion: stored.planningVersion };
    }
    const dayDetails = { ...stored.document.dayDetails };
    for (const day of result.next.days) if (!dayDetails[day.id]) dayDetails[day.id] = { anchor: null, endAnchor: null, legs: [] };
    const liveVisitIds = new Set(result.next.visits.map(v => v.id));
    const visitDetails = Object.fromEntries(Object.entries(stored.document.visitDetails).filter(([id]) => liveVisitIds.has(id)));
    const nextDoc: TripDocument = {
      ...stored.document, core: result.next, dayDetails, visitDetails, updatedAt: new Date(now()).toISOString(),
    };
    try { TripDocumentSchema.parse(nextDoc); } catch { return errorReply(reply, 409, 'INVALID_COMMAND', 'Command would produce an incompatible trip projection.'); }
    const nextLedger = [...stored.ledger, result.pendingOperation];
    const saved = storage.saveTrip({
      ...stored, document: nextDoc, ledger: nextLedger, planningVersion: result.next.trip.planningVersion, updatedAt: now(),
    }, stored.revision, stored.planningVersion);
    if (!saved.ok) return errorReply(reply, 409, 'CONFLICT', 'Concurrent update; retry with fresh state.', { currentRevision: saved.currentRevision });
    return {
      document: projectForActor(saved.trip, actorId), receipt: result.pendingOperation.receipt, replayed: false,
      revision: saved.trip.revision, planningVersion: saved.trip.planningVersion,
    };
  });

  app.get('/api/sync/conversations/:id', async (req: any, reply: any) => {
    const auth = authorize(req, reply, false); if (!auth) return;
    const conversationId = String(req.params.id);
    if (!conversationAccess(auth.session, conversationId, false))
      return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Not authorized to access this conversation.');
    const stored = storage.getConversation(auth.session.ownerScope, conversationId);
    return { conversationId, version: stored?.version ?? 0, messages: stored?.messages ?? [] };
  });
  app.put('/api/sync/conversations/:id', async (req: any, reply: any) => {
    const auth = authorize(req, reply); if (!auth) return;
    const conversationId = String(req.params.id);
    if (!conversationAccess(auth.session, conversationId, true))
      return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Not authorized to update this conversation.');
    const parsed = z.array(conversationMessageSchema).max(80).safeParse(req.body?.messages);
    if (!parsed.success) return errorReply(reply, 400, 'INVALID_MESSAGES', 'Invalid conversation messages.');
    const expectedVersion = req.body.expectedVersion === undefined ? undefined : Number(req.body.expectedVersion);
    if (expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0)) return errorReply(reply, 400, 'INVALID_VERSION', 'Invalid expectedVersion.');
    const saved = storage.putConversation(auth.session.ownerScope, conversationId, parsed.data, now(), expectedVersion);
    if (!saved) {
      const current = storage.getConversation(auth.session.ownerScope, String(req.params.id));
      return errorReply(reply, 409, 'STALE_CONVERSATION', 'Conversation changed elsewhere.', { currentVersion: current?.version ?? 0 });
    }
    return { conversationId: saved.conversationId, version: saved.version, messages: saved.messages };
  });
}

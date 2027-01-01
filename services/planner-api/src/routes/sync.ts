import type Fastify from 'fastify';
import { evaluateCommand, type ManualCommand, type StoredOperation } from '@morrow/domain';
import { TripDocumentSchema, type TripDocument } from '@morrow/web-core';
import { z } from 'zod';
import type { PlannerStorage, StoredTrip } from '../storage.ts';
import { canAccessConversation, canEdit, domainContext, mergePrivateFields, projectForActor } from '../sync-projection.ts';
import { ACTOR_ID_PATTERN, conversationMessageSchema, defaultSessionActorId, errorReply, type Session } from '../security.ts';

const deleteSchema = z.object({ expectedRevision: z.number().int().nonnegative() }).strict();
const memberSchema = deleteSchema.extend({ role: z.enum(['editor', 'viewer']).nullable() });
const stale = (reply: any, currentRevision: number | null) =>
  errorReply(reply, 409, 'STALE_REVISION', 'Trip changed on another device; pull and retry.', { currentRevision });

type SyncRoutesOptions = {
  authorize: (req: any, reply: any, requireCsrf?: boolean) => { id: string; session: Session } | null;
  storage: PlannerStorage;
  now: () => number;
};

export function registerSyncRoutes(app: ReturnType<typeof Fastify>, opts: SyncRoutesOptions): void {
  const { authorize, storage, now } = opts;

  // ---------- Cross-device trip & conversation sync (SQLite + domain CAS + private view isolation) ----------

  /**
   * Resolve the caller's domain actor for a stored trip (never stored.actorId):
   * - If session.actorId is an active member, use it directly.
   * - Unbound default-scope sessions (same ownerScope household/browser principal) act as THIS trip's creator
   *   per request WITHOUT mutating or persisting session.actorId, so the same browser can own many trips
   *   (each TripDocument gets its own random creatorId).
   * - Sessions explicitly bound to a non-member identity get null (403), never a silent fallback to creator.
   */
  function resolveCallerActor(stored: StoredTrip, session: Session): string | null {
    const isActiveMember = (id: string) => stored.document.core.trip.members.some(m => m.actorId === id && m.active);
    if (isActiveMember(session.actorId)) return session.actorId;
    if (session.actorId === defaultSessionActorId(session.ownerScope)) return stored.document.core.trip.creatorId;
    return null;
  }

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

  function requireOwner(req: any, reply: any) {
    const auth = authorize(req, reply); if (!auth) return;
    const stored = storage.getTrip(auth.session.ownerScope, String(req.params.id));
    if (!stored) { errorReply(reply, 404, 'TRIP_NOT_FOUND', 'Trip not found.'); return; }
    const actorId = resolveCallerActor(stored, auth.session);
    if (!actorId || !stored.document.core.trip.members.some(m => m.actorId === actorId && m.active && m.role === 'owner')) {
      errorReply(reply, 403, 'NOT_AUTHORIZED', 'Only an active owner can manage this trip.');
      return;
    }
    return { stored, actorId };
  }

  app.delete('/api/sync/trips/:id', async (req: any, reply: any) => {
    const owner = requireOwner(req, reply); if (!owner) return;
    const parsed = deleteSchema.safeParse(req.body);
    if (!parsed.success) return errorReply(reply, 400, 'INVALID_REVISION', 'Provide expectedRevision.');
    const { stored } = owner;
    if (parsed.data.expectedRevision !== stored.revision) return stale(reply, stored.revision);
    const result = storage.deleteTrip(stored.ownerScope, stored.tripId, stored.revision);
    if (!result.ok) return stale(reply, result.currentRevision);
    return { deleted: true };
  });

  app.patch('/api/sync/trips/:id/members/:actorId', async (req: any, reply: any) => {
    const owner = requireOwner(req, reply); if (!owner) return;
    const { actorId, stored } = owner;
    const target = String(req.params.actorId);
    const parsed = memberSchema.safeParse(req.body);
    if (!parsed.success || !ACTOR_ID_PATTERN.test(target) || target === defaultSessionActorId(stored.ownerScope))
      return errorReply(reply, 400, 'INVALID_MEMBER', 'Provide a member ID, expectedRevision and an editor, viewer or null role.');
    const { expectedRevision, role } = parsed.data;
    if (expectedRevision !== stored.revision) return stale(reply, stored.revision);
    const { document } = stored;
    const { trip } = document.core;
    const member = trip.members.find(m => m.actorId === target);
    if (target === trip.creatorId || target === trip.ownerId || member?.role === 'owner')
      return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Cannot remove or reassign an owner or creator.');
    if (role === null) {
      if (!member?.active) return errorReply(reply, 404, 'MEMBER_NOT_FOUND', 'Active member not found.');
      // Preserve attribution and entity references without granting future access.
      member.active = false;
    } else if (member) {
      member.role = role;
      member.active = true;
    } else trip.members.push({ actorId: target, role, active: true });
    trip.membershipVersion++;
    document.core.localRevision++;
    const timestamp = now();
    document.updatedAt = new Date(timestamp).toISOString();
    if (!TripDocumentSchema.safeParse(document).success) return errorReply(reply, 400, 'INVALID_MEMBER', 'Invalid member change.');
    const result = storage.saveTrip({ ...stored, updatedAt: timestamp }, stored.revision, stored.planningVersion);
    if (!result.ok) return stale(reply, result.currentRevision);
    return { document: projectForActor(result.trip, actorId), revision: result.trip.revision, planningVersion: result.trip.planningVersion };
  });

  app.put('/api/sync/trips/:id', async (req: any, reply: any) => {
    const auth = authorize(req, reply); if (!auth) return;
    const existingForUrl = storage.getTrip(auth.session.ownerScope, String(req.params.id));
    if (existingForUrl) {
      // Check protected membership/identity fields before full schema parsing so partial forgeries still return 403, not 400.
      const callerActor = resolveCallerActor(existingForUrl, auth.session);
      const callerMember = callerActor ? existingForUrl.document.core.trip.members.find(m => m.actorId === callerActor && m.active) : undefined;
      const rawTrip = req.body?.document?.core?.trip;
      if (rawTrip && typeof rawTrip === 'object') {
        const beforeTrip = existingForUrl.document.core.trip;
        if (rawTrip.creatorId !== undefined && rawTrip.creatorId !== beforeTrip.creatorId)
          return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Trip creatorId cannot be changed.');
        const memberTuple = (members: unknown) => Array.isArray(members)
          ? members.map(m => (m && typeof m === 'object' ? [(m as { actorId?: unknown }).actorId, (m as { role?: unknown }).role, (m as { active?: unknown }).active] : m))
          : members;
        if (callerMember?.role !== 'owner' && (rawTrip.ownerId !== beforeTrip.ownerId ||
            rawTrip.membershipVersion !== beforeTrip.membershipVersion || rawTrip.id !== beforeTrip.id ||
            JSON.stringify(memberTuple(rawTrip.members)) !== JSON.stringify(memberTuple(beforeTrip.members))))
          return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Only trip owners can modify ownerId, members, membershipVersion or core.trip.id.');
      }
    }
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
      const callerMember = existing.document.core.trip.members.find(m => m.actorId === actorId && m.active);
      if (callerMember?.role !== 'owner') {
        const beforeTrip = existing.document.core.trip;
        const nextTrip = incoming.core.trip;
        if (nextTrip.ownerId !== beforeTrip.ownerId || nextTrip.membershipVersion !== beforeTrip.membershipVersion ||
            nextTrip.id !== beforeTrip.id ||
            nextTrip.members.length !== beforeTrip.members.length ||
            nextTrip.members.some((m, i) => m.actorId !== beforeTrip.members[i]?.actorId || m.role !== beforeTrip.members[i]?.role || m.active !== beforeTrip.members[i]?.active))
          return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Only trip owners can modify ownerId, members, membershipVersion or core.trip.id.');
      }
      // Even an explicit overwrite using a freshly read CAS revision must not silently undo
      // a more recent membership revocation from another device.
      if (incoming.core.trip.membershipVersion < existing.document.core.trip.membershipVersion) return stale(reply, existing.revision);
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
    if (!stored.ok) return stale(reply, stored.currentRevision);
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
    if (!canAccessConversation(auth.session.ownerScope, conversationId, auth.session, storage))
      return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Not authorized to access this trip conversation.');
    const stored = storage.getConversation(auth.session.ownerScope, conversationId);
    return { conversationId, version: stored?.version ?? 0, messages: stored?.messages ?? [] };
  });
  app.put('/api/sync/conversations/:id', async (req: any, reply: any) => {
    const auth = authorize(req, reply); if (!auth) return;
    const conversationId = String(req.params.id);
    if (!canAccessConversation(auth.session.ownerScope, conversationId, auth.session, storage, 'write'))
      return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Not authorized to modify this trip conversation.');
    const parsed = z.array(conversationMessageSchema).max(80).safeParse(req.body?.messages);
    if (!parsed.success) return errorReply(reply, 400, 'INVALID_MESSAGES', 'Invalid conversation messages.');
    const expectedVersion = req.body.expectedVersion === undefined ? undefined : Number(req.body.expectedVersion);
    if (expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0)) return errorReply(reply, 400, 'INVALID_VERSION', 'Invalid expectedVersion.');
    const saved = storage.putConversation(auth.session.ownerScope, conversationId, parsed.data, now(), expectedVersion, auth.session.actorId);
    if (!saved) {
      const current = storage.getConversation(auth.session.ownerScope, conversationId);
      return errorReply(reply, 409, 'STALE_CONVERSATION', 'Conversation changed elsewhere.', { currentVersion: current?.version ?? 0 });
    }
    return { conversationId: saved.conversationId, version: saved.version, messages: saved.messages };
  });
}

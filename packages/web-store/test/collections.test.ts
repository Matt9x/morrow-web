import { beforeEach, describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { applyChanges, createSampleTrip, type PlanChange } from '@morrow/web-core';
import { openTripStore } from '../src/index.ts';

beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });

describe('P2 web-store transactional commits and undo for pool, checklists and notes', () => {
  it('persists pool/checklist/note changes atomically via store.apply and restores them via store.undo with opId idempotency', async () => {
    const store = await openTripStore();
    const sample = createSampleTrip('杭州', 1);
    const saved = await store.save(sample, { expectedRevision: null, opId: 'init-save' });

    const batch: PlanChange[] = [
      { kind: 'addUnscheduledPlace', place: { id: 'pool-p1', name: '备选书店', coordinate: null, address: null, adcode: null, provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true }, unscheduledId: 'pool-u1' },
      { kind: 'upsertChecklistItem', scope: 'shared', itemId: 'sc-a', category: '药品', label: '创可贴', checked: false },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'pc-a', category: '私', label: '个人卡包', checked: true },
      { kind: 'upsertPrivateNote', noteId: 'pn-a', visitId: null, body: '仅本人的行程备忘' },
    ];
    const after = await store.apply(saved.id, batch, { expectedRevision: saved.revision, opId: 'batch-collections' });
    expect(after.core.unscheduledPlaces).toHaveLength(1);
    expect(after.core.sharedChecklistItems).toHaveLength(1);
    expect(after.core.privateChecklistItems).toHaveLength(1);
    expect(after.core.privateNotes).toHaveLength(1);

    // Re-opening store sees persisted rows.
    const reopened = await openTripStore();
    const persisted = await reopened.get(saved.id);
    expect(persisted?.core.privateNotes[0]?.body).toBe('仅本人的行程备忘');
    reopened.close();

    // Idempotent replay of same opId + same payload returns identical document without duplicating items.
    const replayed = await store.apply(saved.id, batch, { expectedRevision: saved.revision, opId: 'batch-collections' });
    expect(replayed).toEqual(after);
    expect(replayed.core.sharedChecklistItems).toHaveLength(1);

    // Same opId with different payload throws OP_ID_CONFLICT and mutates nothing.
    await expect(store.apply(saved.id, [{ kind: 'deletePrivateNote', noteId: 'pn-a' }], { expectedRevision: saved.revision, opId: 'batch-collections' }))
      .rejects.toThrow('OP_ID_CONFLICT');
    expect((await store.get(saved.id))?.core.privateNotes).toHaveLength(1);

    // Undo restores pre-batch pool, checklists, private notes and visit list in one transaction.
    const undone = await store.undo(saved.id, 'undo-collections');
    expect(undone.core.unscheduledPlaces).toHaveLength(0);
    expect(undone.core.sharedChecklistItems).toHaveLength(0);
    expect(undone.core.privateChecklistItems).toHaveLength(0);
    expect(undone.core.privateNotes).toHaveLength(0);
    expect(undone.core.visits).toHaveLength(sample.core.visits.length);
    expect(undone.revision).toBe(after.revision + 1);
    expect(await store.get(saved.id)).toEqual(undone);
    store.close();
  });

  it('rejects parking a locked visit inside IndexedDB transaction and leaves stored document unchanged', async () => {
    const store = await openTripStore();
    const sample = createSampleTrip('杭州', 1);
    const saved = await store.save(sample, { expectedRevision: null, opId: 'init-lock' });
    const visitId = saved.core.days[0]!.visitIds[0]!;
    const locked = await store.setProtection(saved.id, { kind: 'SET_STOP_PROTECTION', visitId, locked: true, reason: 'booking' },
      { opId: 'lock-op', expectedRevision: saved.revision });

    await expect(store.apply(saved.id, [{ kind: 'parkVisit', visitId }], { expectedRevision: locked.revision, opId: 'park-locked' }))
      .rejects.toThrow('PROPOSAL_REJECTED');
    const stillThere = await store.get(saved.id);
    expect(stillThere?.core.visits.some(v => v.id === visitId)).toBe(true);
    expect(stillThere?.core.unscheduledPlaces).toHaveLength(0);
    expect(stillThere).toEqual(locked);

    // Manual note on locked visit IS permitted and undoable independently.
    const noted = await store.apply(saved.id, [{ kind: 'upsertPrivateNote', visitId, body: '锁定站点旁的停车贴士' }],
      { expectedRevision: locked.revision, opId: 'note-on-locked' });
    expect(noted.core.privateNotes[0]?.body).toBe('锁定站点旁的停车贴士');
    expect(noted.visitDetails[visitId]?.protection).toEqual(locked.visitDetails[visitId]?.protection);
    const unNoted = await store.undo(saved.id, 'undo-note-on-locked');
    expect(unNoted.core.privateNotes).toHaveLength(0);
    expect(unNoted.visitDetails[visitId]?.protection).toEqual(locked.visitDetails[visitId]?.protection);
    void applyChanges;
    store.close();
  });
});

describe('non-creator actorId in store.apply and store.undo (High 3)', () => {
  it('editor member bob adds/edits/undoes only his own private notes and checklist items while creator items and attribution stay intact', async () => {
    const store = await openTripStore();
    const sample = structuredClone(createSampleTrip('杭州', 1));
    const creator = sample.core.trip.creatorId;
    sample.core.trip.members.push({ actorId: 'bob', role: 'editor', active: true });
    const saved = await store.save(sample, { expectedRevision: null, opId: 'seed-member-bob' });

    // Creator (default actorId) writes her own private note & checklist first.
    const afterCreator = await store.apply(saved.id, [
      { kind: 'upsertPrivateNote', noteId: 'creator-pn', visitId: null, body: 'Alice 的私人备忘' },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'creator-pc', category: '私', label: 'Alice 的物品' },
    ], { expectedRevision: saved.revision, opId: 'alice-private-init' });
    expect(afterCreator.core.privateNotes.find(n => n.id === 'creator-pn')?.creatorId).toBe(creator);

    // Bob (editor, non-creator) writes his own private note & checklist via store.apply with actorId.
    const afterBob = await store.apply(saved.id, [
      { kind: 'upsertPrivateNote', noteId: 'bob-pn', visitId: afterCreator.core.visits[0]!.id, body: 'Bob 的私人备忘' },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'bob-pc', category: 'Bob', label: 'Bob 的雨伞' },
    ], { expectedRevision: afterCreator.revision, opId: 'bob-private-init', actorId: 'bob' });
    expect(afterBob.core.privateNotes.find(n => n.id === 'bob-pn')?.creatorId).toBe('bob');
    expect(afterBob.core.privateChecklistItems.find(i => i.id === 'bob-pc')?.creatorId).toBe('bob');

    // Bob edits his own item.
    const bobEdited = await store.apply(saved.id, [
      { kind: 'upsertPrivateNote', noteId: 'bob-pn', body: 'Bob 修改后的备忘' },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'bob-pc', category: 'Bob', label: 'Bob 的雨伞', checked: true },
    ], { expectedRevision: afterBob.revision, opId: 'bob-private-edit', actorId: 'bob' });
    expect(bobEdited.core.privateNotes.find(n => n.id === 'bob-pn')?.body).toBe('Bob 修改后的备忘');

    // Undo most recent op (Bob's edit) with actorId=bob -> Bob's edit reverted; Alice's items untouched.
    const undoneEdit = await store.undo(saved.id, 'undo-bob-edit', { actorId: 'bob' });
    expect(undoneEdit.core.privateNotes.find(n => n.id === 'bob-pn')?.body).toBe('Bob 的私人备忘');
    expect(undoneEdit.core.privateNotes.find(n => n.id === 'bob-pn')?.creatorId).toBe('bob');
    expect(undoneEdit.core.privateChecklistItems.find(i => i.id === 'bob-pc')?.checked).toBe(false);
    expect(undoneEdit.core.privateNotes.find(n => n.id === 'creator-pn')?.body).toBe('Alice 的私人备忘');

    // Non-active member actorId in store.apply falls back to creatorId.
    const fallback = await store.apply(saved.id, [
      { kind: 'upsertPrivateNote', noteId: 'fallback-pn', visitId: null, body: '陌生人回退归属' },
    ], { expectedRevision: undoneEdit.revision, opId: 'stranger-fallback', actorId: 'unknown-stranger' });
    expect(fallback.core.privateNotes.find(n => n.id === 'fallback-pn')?.creatorId).toBe(creator);
    store.close();
  });
});

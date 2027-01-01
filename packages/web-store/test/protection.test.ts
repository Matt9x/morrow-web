import { beforeEach, describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { applyChanges, applyProposal, createTripDocument, type PlanChange, type PlanProposal, type TripDocument } from '@morrow/web-core';
import { openTripStore } from '../src/index.ts';

const day = '2026-11-21', now = '2026-11-17T04:00:00Z';
const evidence = { provenance: 'AMAP' as const, estimated: false, applicableDate: day,
  retrievedAt: '2026-11-17T03:00:00Z', expiresAt: '2026-11-27T03:00:00Z' };
const place = (id: string) => ({ ...evidence, id, name: id, address: null, coordinate: null, adcode: null });

function withVisit(): TripDocument {
  const doc = createTripDocument({ city: '苏州', startDate: day, dayCount: 1, people: 2, hotel: null, hotelCostMinor: 0,
    totalBudgetMinor: 100000, dailyStart: '08:00', dailyEnd: '18:00', maxWalkMeters: 4000, maxTransfers: 2,
    mustVisit: [], preferences: [], naturalLanguage: '' }, now);
  const dayId = doc.core.days[0]!.id;
  const result = applyChanges(doc, [
    { kind: 'setAnchor', dayId, anchor: place('hotel'), endAnchor: place('hotel') },
    { kind: 'addVisit', dayId, place: place('museum'), title: '展馆', minimumStayMinutes: 30, costMinor: 0,
      internalWalkMeters: 100, openingWindow: { start: '08:00', end: '20:00' },
      timing: { arrival: `${day}T10:00:00+08:00`, depart: `${day}T11:00:00+08:00` } },
  ], now);
  if (!result.ok) throw new Error(JSON.stringify(result.findings));
  return result.document;
}

function preview(doc: TripDocument, changes: PlanChange[]): PlanProposal {
  return { id: 'preview', baseRevision: doc.revision, createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600000).toISOString(), summary: '待确认的局部变更', changes, sources: [],
    validation: { status: 'DRAFT', findings: [] } };
}

async function seed() {
  const store = await openTripStore();
  const original = withVisit();
  const saved = await store.save(original, { expectedRevision: null, opId: 'create' });
  return { store, original, saved, visitId: saved.core.visits[0]!.id };
}

beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });

describe('local protection transactions', () => {
  it('commits a lock, keeps it across a reopen and records a receipt', async () => {
    const { store, original, saved, visitId } = await seed();
    const locked = await store.setProtection(original.id, { kind: 'SET_STOP_PROTECTION', visitId, locked: true, reason: 'booking' },
      { opId: 'lock-1', expectedRevision: saved.revision });
    expect(locked.revision).toBe(saved.revision + 1);
    expect(locked.visitDetails[visitId]!.protection).toEqual({ locked: true, reason: 'booking' });
    expect(await store.queryReceipt(original.id, 'lock-1')).toMatchObject({ revision: locked.revision });
    const replay = await store.setProtection(original.id, { kind: 'SET_STOP_PROTECTION', visitId, locked: true, reason: 'booking' }, { opId: 'lock-1' });
    expect(replay.revision).toBe(locked.revision);
    store.close();

    const reopened = await openTripStore();
    expect(await reopened.lastUndoableOp(original.id)).toBe('lock-1');
    expect((await reopened.get(original.id))!.visitDetails[visitId]!.protection).toEqual({ locked: true, reason: 'booking' });
    const unlocked = await reopened.setProtection(original.id, { kind: 'SET_STOP_PROTECTION', visitId, locked: false }, { opId: 'unlock-1' });
    expect(unlocked.visitDetails[visitId]!.protection).toBeUndefined();
    expect(unlocked.revision).toBe(locked.revision + 1);
    reopened.close();
  });

  it('refuses a stale decision and keeps the committed lock', async () => {
    const { store, original, saved, visitId } = await seed();
    await store.setProtection(original.id, { kind: 'SET_STOP_PROTECTION', visitId, locked: true, reason: 'manual' }, { opId: 'lock-1' });
    await expect(store.setProtection(original.id, { kind: 'SET_STOP_PROTECTION', visitId, locked: false },
      { opId: 'unlock-stale', expectedRevision: saved.revision })).rejects.toThrow('STALE_REVISION');
    expect((await store.get(original.id))!.visitDetails[visitId]!.protection).toEqual({ locked: true, reason: 'manual' });
    store.close();
  });

  it('retires a pending preview after the lock and blocks a rebased one that touches the anchor', async () => {
    const { store, original, saved, visitId } = await seed();
    const pending = preview(saved, [{ kind: 'updateVisit', visitId, title: '锁之前的预览' }]);
    const locked = await store.setProtection(original.id, { kind: 'SET_STOP_PROTECTION', visitId, locked: true, reason: 'booking' }, { opId: 'lock-1' });
    await expect(store.applyProposal(original.id, pending, { opId: 'apply-stale' })).rejects.toThrow('STALE_REVISION');
    await expect(store.applyProposal(original.id, { ...pending, baseRevision: locked.revision }, { opId: 'apply-anchored' }))
      .rejects.toThrow('PROPOSAL_REJECTED');
    const current = (await store.get(original.id))!;
    expect(current.revision).toBe(locked.revision);
    expect(current.core.visits[0]!.title).toBe('展馆');
    store.close();
  });

  it('restores the previous protection through undo', async () => {
    const { store, original, visitId } = await seed();
    const before = (await store.get(original.id))!;
    await store.setProtection(original.id, { kind: 'SET_STOP_PROTECTION', visitId, locked: true, reason: 'appointment' }, { opId: 'lock-1' });
    const undone = await store.undo(original.id, 'undo-lock-1');
    expect(undone.visitDetails[visitId]!.protection).toBeUndefined();
    expect(undone.revision).toBeGreaterThan(before.revision);
    store.close();
  });
  it('does not let a locked visit be unlocked while editing booking metadata', () => {
    const original=withVisit();
    const visitId=original.core.visits[0]!.id;
    const locked=applyChanges(original,[{kind:'updateVisit',visitId,protection:{locked:true,reason:'booking'}}]);
    if(!locked.ok)throw new Error(locked.code);
    const attempt=applyChanges(locked.document,[{kind:'updateVisit',visitId,protection:{locked:false,reason:'manual'},costMinor:500,
      booking:{category:'activity',confirmedAt:null,trainCode:null,remark:'should be refused'}}]);
    expect(attempt.ok).toBe(false);
    expect(attempt.ok ? '' : attempt.code).toBe('PROPOSAL_REJECTED');
  });
  it('rejects planner proposals that try to write private booking details', () => {
    const original=withVisit();
    const visitId=original.core.visits[0]!.id;
    const proposal:PlanProposal={id:'booking-proposal',baseRevision:original.revision,createdAt:'2026-11-14T00:00:00.000Z',
      expiresAt:'2026-11-15T00:00:00.000Z',summary:'test',sources:[],validation:{status:'FEASIBLE',findings:[]},
      changes:[{kind:'updateVisit',visitId,booking:{category:'transit',confirmedAt:null,trainCode:'G123',remark:'private'}}]};
    const result=applyProposal(original,proposal,'2026-11-14T01:00:00.000Z');
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.code).toBe('PROPOSAL_REJECTED');
  });

  it('reads a v1 IndexedDB row that still stores the string protection form', async () => {
    const original = withVisit(); const visitId = original.core.visits[0]!.id;
    (original.visitDetails[visitId] as { protection?: unknown }).protection = 'fixed';
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('morrow-web-v1', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('trips', { keyPath: 'id' });
        request.result.createObjectStore('operations', { keyPath: ['tripId', 'opId'] }).createIndex('trip', 'tripId');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('trips', 'readwrite');
      transaction.objectStore('trips').put(original);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
    const store = await openTripStore();
    const loaded = (await store.get(original.id))!;
    expect(loaded.visitDetails[visitId]!.protection).toEqual({ locked: true, reason: 'manual' });
    const locked = await store.setProtection(original.id, { kind: 'SET_STOP_PROTECTION', visitId, locked: true, reason: 'transit' }, { opId: 'lock-1' });
    expect(locked.visitDetails[visitId]!.protection).toEqual({ locked: true, reason: 'transit' });
    store.close();
  });
});

it('a one-off exception applies and keeps the lock in a single undoable transaction', async () => {
  const { store, saved, visitId } = await seed();
  const locked = await store.setProtection(saved.id, { kind: 'SET_STOP_PROTECTION', visitId, locked: true, reason: 'appointment' }, { opId: 'protect' });
  const update = preview(locked, [{ kind: 'updateVisit', visitId, title: '更名后的展馆' }]);
  await expect(store.applyProposal(saved.id, update, { opId: 'without-permission' })).rejects.toThrow('PROPOSAL_REJECTED');
  const changed = await store.applyProposal(saved.id, update, { opId: 'confirm', unlockOnce: [visitId] });
  expect(changed.revision).toBe(locked.revision + 1);
  expect(await store.lastUndoableOp(saved.id)).toBe('confirm');
  expect(changed.visitDetails[visitId]!.protection).toEqual(locked.visitDetails[visitId]!.protection);
  expect(changed.core.visits[0]!.title).toBe('更名后的展馆');
  const restored = await store.undo(saved.id, 'undo-confirm');
  expect(restored.visitDetails[visitId]!.protection).toEqual(locked.visitDetails[visitId]!.protection);
  expect(restored.core.visits[0]!.title).toBe(locked.core.visits[0]!.title);
  store.close();
});

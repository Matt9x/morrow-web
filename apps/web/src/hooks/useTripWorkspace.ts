import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  applyChanges, createId, createSampleTrip, createTripDocument, exportBackup, exportIcs, exportMarkdown, importBackup, isLocked, resolveActorId,
} from '@morrow/web-core';
import type { PlanChange, PlanProposal, ProtectionReason, TripDocument, TripRequest } from '@morrow/web-core';
import { openTripStore } from '@morrow/web-store';
import { forgetTripSync } from '../providers/sync';
import { tactileSound } from '@/ui/tactile-sound';
import type { SetupTab } from '@/trip-setup/draft';
import { buildImportedTrip, type ImportedTripInput } from '@/trip-import/build';
import { cities, islandCity, type City } from '../island3d/cities';
import type { Edition } from '../editions/Edition';
import { download, errText, opId, sanitizeFilenameSegment, staticDemo, type StoreOp, type TripStore } from '../workbench/shared';

type WorkspaceOptions = {
  view: Edition; dayId: string; setDayId: Dispatch<SetStateAction<string>>;
  setCreateTab: Dispatch<SetStateAction<SetupTab | null>>;
  setFamilyPane: Dispatch<SetStateAction<'discovery' | 'repair' | 'replay' | null>>;
  setMenuOpen: Dispatch<SetStateAction<boolean>>;
  setFocusedStop: Dispatch<SetStateAction<string>>;
  setError: Dispatch<SetStateAction<string>>;
  setFeedback: Dispatch<SetStateAction<string>>;
  setImportError: Dispatch<SetStateAction<string>>;
  abortRef: { current: AbortController | null };
  currentTrip: { current: TripDocument | null };
  sessionReadyRef: { current: boolean };
  sessionActorIdRef: { current: string };
  boundActorRef: { current: string };
  busy: boolean;
  setProposal: Dispatch<SetStateAction<PlanProposal | null>>;
  setTrace: Dispatch<SetStateAction<string[]>>;
  setTempUnlocks: Dispatch<SetStateAction<string[]>>;
  scheduleSyncPushRef: { current: (doc: TripDocument) => void };
};

/** Only newly created single-owner documents can be bound to an explicit LAN identity. */
export function bindNewTrip(doc: TripDocument, actorId: string): TripDocument {
  const trip = doc.core.trip;
  if (!actorId || actorId === trip.creatorId || trip.members.length !== 1 || trip.members[0]?.role !== 'owner') return doc;
  const next = structuredClone(doc);
  next.core.trip.creatorId = next.core.trip.ownerId = next.core.trip.members[0]!.actorId = actorId;
  for (const record of [...next.core.visits, ...next.core.unscheduledPlaces, ...next.core.sharedChecklistItems,
    ...next.core.privateChecklistItems, ...next.core.tripPreferences, ...next.core.actorPreferences, ...next.core.privateNotes, ...next.core.tombstones]) {
    if (record.creatorId === trip.creatorId) record.creatorId = actorId;
  }
  for (const item of next.core.privateRevisions) if (item.actorId === trip.creatorId) item.actorId = actorId;
  return next;
}

export function useTripWorkspace(opts: WorkspaceOptions) {
  const {
    view, dayId, setDayId, setCreateTab, setFamilyPane, setMenuOpen, setFocusedStop,
    setError, setFeedback, setImportError, abortRef, currentTrip, sessionReadyRef, sessionActorIdRef,
    busy, setProposal, setTrace, setTempUnlocks, scheduleSyncPushRef,
  } = opts;

  const [store, setStore] = useState<TripStore | null>(null);
  const [trips, setTrips] = useState<TripDocument[]>([]);
  const [doc, setDoc] = useState<TripDocument | null>(null);
  const resumeTrip = useRef<TripDocument | null>(null);

  currentTrip.current = doc;
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');

  const [lastOp, setLastOp] = useState<string | null>(null);
  useEffect(() => {
    setLastOp(null);
    if (!store || !doc) return;
    let active = true;
    void store.lastUndoableOp(doc.id, doc.revision).then(op => {
      if (active && currentTrip.current === doc) setLastOp(op);
    }).catch(() => { if (active && currentTrip.current === doc) setLastOp(null); });
    return () => { active = false; };
  }, [store, doc?.id]);

  const pendingDiscovery = useRef<{ input: string; trip: TripDocument; operation: string } | null>(null);
  const [soundOn, setSoundOn] = useState(() => tactileSound.enabled);
  const [pulse, setPulse] = useState<{ id: string; kind: 'lock' | 'unlock' } | null>(null);
  const [entering, setEntering] = useState(false);
  const [shifting, setShifting] = useState(false);
  const pulseTimer = useRef<number | null>(null);
  const enterTimer = useRef<number | null>(null);
  const shiftTimer = useRef<number | null>(null);

  const liveIsland = view === 'island' && !!doc && islandCity(doc.request.city) !== null;
  const currentDay = doc?.core.days.find((d) => d.id === dayId) ?? doc?.core.days[0];

  const scheduleSyncPush = useCallback((d: TripDocument) => scheduleSyncPushRef.current(d), [scheduleSyncPushRef]);

  useEffect(() => tactileSound.arm(), []);
  useEffect(() => () => {
    for (const timer of [pulseTimer.current, enterTimer.current, shiftTimer.current]) {
      if (timer) window.clearTimeout(timer);
    }
  }, []);

  const flashPulse = (id: string, kind: 'lock' | 'unlock') => {
    setPulse({ id, kind });
    if (pulseTimer.current) window.clearTimeout(pulseTimer.current);
    pulseTimer.current = window.setTimeout(() => setPulse(null), 520);
  };
  const startEntrance = () => {
    setEntering(true);
    if (enterTimer.current) window.clearTimeout(enterTimer.current);
    enterTimer.current = window.setTimeout(() => setEntering(false), 900);
  };
  const flashShift = () => {
    setShifting(true);
    if (shiftTimer.current) window.clearTimeout(shiftTimer.current);
    shiftTimer.current = window.setTimeout(() => setShifting(false), 300);
  };
  const toggleSound = () => {
    const next = !soundOn;
    tactileSound.setEnabled(next);
    setSoundOn(next);
    if (next) { void tactileSound.resume(); tactileSound.play('tick'); }
  };

  useEffect(() => {
    let active = true;
    let openedStore: TripStore | null = null;
    void openTripStore().then(async (opened) => {
      openedStore = opened;
      if (!active) { await opened.close(); return; }
      setStore(opened);
      const all = await opened.list();
      if (!active) return;
      setTrips(all);
      let lastTripId: string | null = null;
      try { lastTripId = localStorage.getItem('morrow.last-open-trip'); } catch { /* IndexedDB may still be available. */ }
      const previous = all.find(trip => trip.id === lastTripId) ?? all[0] ?? null;
      // A city link opens a read-only cover, even if another trip was open on this device.
      if (view === 'island' && islandCity(new URL(location.href).searchParams.get('city') ?? '')) {
        resumeTrip.current = previous;
      } else setDoc(previous);
      setLoadState('ready');
    }).catch((e: unknown) => { if (active) { setError(errText(e)); setLoadState('error'); } });
    return () => { active = false; abortRef.current?.abort(); openedStore?.close(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!doc) { setDayId(''); return; }
    if (!doc.core.days.some((d) => d.id === dayId)) setDayId(doc.core.days[0]?.id ?? '');
  }, [doc, dayId]);

  useEffect(() => {
    if (!doc?.id) return;
    const url = new URL(location.href);
    if (islandCity(url.searchParams.get('city') ?? '')) {
      url.searchParams.delete('city');
      history.replaceState(history.state, '', url);
    }
    try { localStorage.setItem('morrow.last-open-trip', doc.id); } catch { /* Optional last-open preference. */ }
  }, [doc?.id]);

  const effectiveActorForDoc = (target: TripDocument | null | undefined): string | undefined =>
    target ? resolveActorId(target.core, sessionReadyRef.current ? sessionActorIdRef.current : undefined) : undefined;

  const persist = useCallback(async (next: TripDocument, expectedRevision: number | null, operationId = opId()) => {
    if (!store) throw new Error('本地行程存储尚未就绪。');
    const input = expectedRevision === null && sessionReadyRef.current ? bindNewTrip(next, opts.boundActorRef.current) : next;
    const saved = await store.save(input, { expectedRevision, opId: operationId } satisfies StoreOp);
    currentTrip.current = saved;
    setDoc(saved); setTrips(items => [saved, ...items.filter(item => item.id !== saved.id)]); setLastOp(null); setFeedback('已保存在此设备'); setError('');
    if (expectedRevision === null && sessionReadyRef.current) scheduleSyncPush(saved);
    return saved;
  }, [store, scheduleSyncPush, opts.boundActorRef, sessionReadyRef]);

  const saveEditsFor = useCallback(async (baseDoc: TripDocument, changes: PlanChange[]) => {
      if (busy) throw new Error('行程正在更新，请稍后重试。');
      if (!store) throw new Error('本地行程存储尚未就绪。');
      const bound = opts.boundActorRef.current;
      if (bound && !baseDoc.core.trip.members.some(m => m.actorId === bound && m.active)) {
        throw new Error('当前身份不是行程成员，请切换身份或退出登录后编辑本机行程。');
      }
      const operationId = opId();
      const saved = await store.apply(baseDoc.id, changes, { expectedRevision: baseDoc.revision, opId: operationId, actorId: effectiveActorForDoc(baseDoc) });
      setTrips(items => items.map(item => item.id === saved.id ? saved : item));
      scheduleSyncPush(saved);
      if (currentTrip.current?.id !== saved.id) return saved;
      currentTrip.current = saved;
      if (liveIsland && changes.some(change=>change.kind==='addVisit')) {
        const created=saved.core.visits.find(v=>!baseDoc.visitDetails[v.id] && v.dayId===currentDay?.id);
        if (created) setFocusedStop(created.id);
      }
      setDoc(saved); setProposal(null); setLastOp(operationId); setFeedback('已保存在此设备'); setError('');
      return saved;
  }, [busy, store, liveIsland, currentDay?.id, scheduleSyncPush, opts.boundActorRef]);

  // Resolve the base inside the queue, not when the user clicks. A rejected edit cannot poison later ones.
  const editQueue = useRef<Promise<void>>(Promise.resolve());
  const enqueue = useCallback(<T,>(action: (base: TripDocument) => Promise<T>) => {
    const tripId = doc?.id;
    const actor = sessionActorIdRef.current;
    const task = editQueue.current.then(() => {
      const base = currentTrip.current;
      if (!base || base.id !== tripId || actor !== sessionActorIdRef.current) throw new Error('行程或成员已切换，请重新操作。');
      return action(base);
    });
    editQueue.current = task.then(() => {}, () => {});
    return task;
  }, [doc?.id, currentTrip, sessionActorIdRef]);

  const saveEdits = useCallback((changes: PlanChange[]) => enqueue(async base => {
    await saveEditsFor(base, changes);
  }), [enqueue, saveEditsFor]);

  const edit = async (changes: PlanChange[]): Promise<boolean> => {
    try { await saveEdits(changes); return true; }
    catch (e) { setError(errText(e)); return false; }
  };

  const setProtection = async (visitId: string, locked: boolean, reason?: ProtectionReason): Promise<boolean> => {
    if (!store || busy) return false;
    try {
      return await enqueue(async base => {
        const wasLocked = isLocked(base.visitDetails[visitId]?.protection);
        const operationId = opId();
        const saved = await store.setProtection(base.id, { kind: 'SET_STOP_PROTECTION', visitId, locked, reason }, { opId: operationId, expectedRevision: base.revision });
        setTrips(items => items.map(item => item.id === saved.id ? saved : item));
        scheduleSyncPush(saved);
        if (currentTrip.current?.id !== saved.id) return true;
        currentTrip.current = saved;
        setDoc(saved); setLastOp(operationId); setProposal(null); setTempUnlocks([]);
        setFeedback(locked ? '已保护' : '已解除'); setError('');
        if (wasLocked !== locked) {
          if (view === 'classic') tactileSound.play(locked ? 'lock' : 'unlock');
          else tactileSound.perform(view, locked ? 'lock' : 'unlock');
          flashPulse(visitId, locked ? 'lock' : 'unlock');
        }
        return true;
      });
    } catch (e) { setError(errText(e)); return false; }
  };

  const deleteTrip = (removeRemote: (trip: TripDocument) => Promise<void>) => enqueue(async base => {
    if (!store || busy || base.revision !== doc?.revision || (await store.get(base.id))?.revision !== base.revision) {
      throw new Error('行程已更新，请重新确认。');
    }
    await removeRemote(base);
    await store.delete(base.id, base.revision);
    forgetTripSync(base.id);
    try {
      localStorage.removeItem(`morrow.turns.${base.id}`);
      if (localStorage.getItem('morrow.last-open-trip') === base.id) localStorage.removeItem('morrow.last-open-trip');
    } catch { /* Optional browser preferences. */ }
    if (resumeTrip.current?.id === base.id) resumeTrip.current = null;
    const remaining = trips.filter(item => item.id !== base.id);
    setTrips(items => items.filter(item => item.id !== base.id));
    if (currentTrip.current?.id !== base.id) return;
    const next = remaining[0] ?? null;
    currentTrip.current = next; setDoc(next); setDayId(next?.core.days[0]?.id ?? '');
    setLastOp(null); setProposal(null); setTempUnlocks([]); setTrace([]); setMenuOpen(false);
    setFeedback('已删除行程'); setError('');
  });

  const createTrip = async (request: TripRequest) => {
    try {
      const created = createTripDocument(request);
      const saved = await persist(created, null);
      setCreateTab(null); setDayId(saved.core.days[0]?.id ?? ''); setFeedback('行程已创建');
      tactileSound.play('paper'); startEntrance();
    } catch (e) { setError(errText(e)); }
  };

  const importTrip = async (input: ImportedTripInput) => {
    try {
      const created = buildImportedTrip(input);
      const saved = await persist(created, null);
      const firstDayIndex = Math.min(...input.stops.map((stop) => stop.dayIndex));
      setCreateTab(null); setProposal(null);
      setDayId(saved.core.days[firstDayIndex]?.id ?? saved.core.days[0]?.id ?? '');
      setFeedback(`已导入 ${input.stops.length} 个地点`);
      tactileSound.play('paper'); startEntrance();
    } catch (e) { setError(errText(e)); }
  };

  const createFromDiscovery = async (request: TripRequest, starter: { dayIndex: number; title: string; provenance: 'SYNTHETIC' | 'USER' }[] = []) => {
    const input = JSON.stringify([request, starter]);
    const pending = pendingDiscovery.current;
    let created = pending?.input === input ? pending.trip : createTripDocument(request);
    const changes: PlanChange[] = starter.map(stop => ({
      kind: 'addVisit', dayId: created.core.days[stop.dayIndex]!.id, title: stop.title, timing: null, minimumStayMinutes: null, costMinor: null,
      place: { id: createId('place'), name: stop.title, coordinate: null, address: null, adcode: null, provenance: stop.provenance,
        estimated: true, applicableDate: null, retrievedAt: null, expiresAt: null },
    }));
    if (changes.length && pending?.input !== input) {
      const filled = applyChanges(created, changes);
      if (!filled.ok) throw new Error('代表活动未能加入行程，请检查后重试。');
      created = filled.document;
    }
    const operation = pending?.input === input ? pending.operation : opId();
    pendingDiscovery.current = { input, trip: created, operation };
    const saved = await persist(created, null, operation);
    pendingDiscovery.current = null;
    setDayId(saved.core.days[0]!.id); setFamilyPane(null); setProposal(null);
    setFeedback('已按全家选定的目的地创建行程');
    tactileSound.play('paper'); startEntrance();
  };

  const openRepairExample = async (mode: 'repair' | 'replay' = 'repair') => {
    try {
      const { createFamilySample } = await import('../family-repair/sample.ts');
      const saved = await persist(createFamilySample(), null);
      setMenuOpen(false); setDayId(saved.core.days.at(-1)!.id); setProposal(null); setTrace([]); setFamilyPane(mode);
    } catch (e) { setError(errText(e)); }
  };

  const confirmRepair = async (preview: PlanProposal) => {
    if (!store || !doc || busy) throw new Error('请先打开行程，等待当前请求完成。');
    const operationId = opId();
    const saved = await store.applyProposal(doc.id, preview, { opId: operationId });
    currentTrip.current = saved; setDoc(saved); setTrips(await store.list()); setLastOp(operationId); setProposal(null); setFamilyPane(null);
    scheduleSyncPush(saved);
    setFeedback('改程成功');
    tactileSound.play('paper'); startEntrance();
  };

  const sampleFor = (city: City) => trips.find(t =>
    t.request.city === cities[city].city && t.request.preferences.includes('SYNTHETIC PUBLIC SAMPLE'));
  const loadSample = async (city: City) => {
    try {
      setMenuOpen(false);
      const existing = sampleFor(city);
      const saved = existing ?? await persist(createSampleTrip(cities[city].city), null);
      if (existing) setDoc(existing);
      setDayId(saved.core.days[0]?.id ?? ''); setFeedback('已打开示例');
      tactileSound.play('paper'); startEntrance();
    } catch (e) { setError(errText(e)); }
  };

  const undo = async () => {
    if (!doc || !lastOp || !store) return;
    tactileSound.play('tap'); flashShift();
    try {
      const restored = await store.undo(doc.id, opId(), { actorId: effectiveActorForDoc(doc), expectedRevision: doc.revision, targetOpId: lastOp });
      currentTrip.current = restored;
      setDoc(restored); setTrips(await store.list()); setLastOp(null); setFeedback('已撤销'); setProposal(null);
      scheduleSyncPush(restored);
    } catch (e) { setError(errText(e)); }
  };

  const exportJson = () => doc && download(`${sanitizeFilenameSegment(doc.request.city)}-行程备份.json`, exportBackup(doc), 'application/json');
  const [exportWithExtras, setExportWithExtras] = useState(false);
  const exportMd = () => doc && download(`${sanitizeFilenameSegment(doc.request.city)}-行程.md`,
    exportMarkdown(doc, { includeSharedChecklist: exportWithExtras, includeUnscheduledPlaces: exportWithExtras }), 'text/markdown;charset=utf-8');
  const exportCalendar = () => {
    if (!doc) return;
    download(`${sanitizeFilenameSegment(doc.request.city)}-行程日历.ics`, exportIcs(doc), 'text/calendar;charset=utf-8');
    setFeedback('已导出日历（.ics），不含私人信息');
  };
  const importJson = async (file: File) => {
    if (!store) return;
    setImportError('');
    try { const parsed: unknown = JSON.parse(await file.text()); const imported = importBackup(parsed); const saved = await persist(imported, null); setDayId(saved.core.days[0]?.id ?? ''); setFeedback('已导入副本'); }
    catch (e) { setImportError(`导入失败：${errText(e)}`); }
  };

  return {
    store, trips, setTrips, doc, setDoc, resumeTrip, loadState, lastOp, setLastOp,
    soundOn, toggleSound, pulse, entering, shifting, flashPulse, startEntrance, flashShift,
    persist, saveEditsFor, saveEdits, edit, setProtection, effectiveActorForDoc,
    deleteTrip, createTrip, importTrip, createFromDiscovery, openRepairExample, confirmRepair, sampleFor, loadSample, undo,
    exportJson, exportWithExtras, setExportWithExtras, exportMd, exportCalendar, importJson,
  };
}

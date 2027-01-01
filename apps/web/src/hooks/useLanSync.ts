import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { exportBackup, resolveActorId, type TripDocument } from '@morrow/web-core';
import { createSession, endSession, checkSession, sessionFailureText, shouldPromptSessionForm, type SessionFailure } from '../providers/session';
import {
  deleteSyncTrip, forSyncActor, markTripSynced, pushViewerChanges, readSyncRevisions, readTripSyncMeta, tripSyncSignature, updateSyncMember,
  adoptRemoteTrip, overwriteCloudTrip, pullAndMergeSyncTrips, pullSyncTrip, pushConversationAfterTurn,
  pushSyncTripAfterApply, restoreConversationFromSync, saveLocalTripCopy, turnsToSyncMessages, type SyncConflictItem,
} from '../providers/sync';
import type { SyncStatusSummary } from '../sync/SyncStatusControls';
import type { Turn } from '../conversation/Conversation';
import { download, errText, opId, saveLocalTurns, staticDemo, type ClientConfig, type Health } from '../workbench/shared';

type LanSyncOptions = {
  store: Awaited<ReturnType<typeof import('@morrow/web-store').openTripStore>> | null;
  doc: TripDocument | null; currentTrip: { current: TripDocument | null };
  turns: Turn[]; setTurns: Dispatch<SetStateAction<Turn[]>>;
  turnsRef: { current: Turn[] }; turnsDocId: { current: string | undefined };
  busy: boolean;
  csrfTokenRef: { current: string }; sessionReadyRef: { current: boolean }; sessionActorIdRef: { current: string };
  setDoc: (doc: TripDocument | null) => void; setTrips: Dispatch<SetStateAction<TripDocument[]>>;
  setLastOp: (op: string | null) => void; setDayId: (id: string) => void;
  setProposal: Dispatch<SetStateAction<import('@morrow/web-core').PlanProposal | null>>;
  setSettingsOpen: (v: boolean) => void; setMenuOpen: (v: boolean) => void;
  setFeedback: (msg: string) => void;
};

export function useLanSync(opts: LanSyncOptions) {
  const {
    store, doc, currentTrip, turns, setTurns, turnsRef, turnsDocId, busy,
    csrfTokenRef, sessionReadyRef, sessionActorIdRef,
    setDoc, setTrips, setLastOp, setDayId, setProposal, setSettingsOpen, setMenuOpen, setFeedback,
  } = opts;

  const [health, setHealth] = useState<Health | null>(null);
  const [clientConfig, setClientConfig] = useState<ClientConfig | null>(null);
  const [csrfToken, setCsrfToken] = useState('');
  const [sessionReady, setSessionReady] = useState(false);
  const [sessionActorId, setSessionActorId] = useState('');
  const [defaultActor, setDefaultActor] = useState(false);
  const [sessionRequiresCode, setSessionRequiresCode] = useState(true);
  const [sessionDialogOpen, setSessionDialogOpen] = useState(false);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [sessionError, setSessionError] = useState('');
  const [sessionFailureState, setSessionFailureState] = useState<SessionFailure | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncStatus, setSyncStatus] = useState('');
  const [syncConflicts, setSyncConflicts] = useState<SyncConflictItem[]>([]);
  const [dismissedConflictIds, setDismissedConflictIds] = useState<string[]>([]);
  const [conflictBusy, setConflictBusy] = useState(false);
  const [conflictNotice, setConflictNotice] = useState('');

  const syncPushQueues = useRef(new Map<string, Promise<void>>());
  const sessionScope = useRef(new AbortController());
  const rotating = useRef(false);
  const syncEpochs = useRef(new Map<string, number>());
  const lastPushedTurnsKey = useRef('');

  const resetSession = useCallback(() => {
    sessionScope.current.abort(); sessionScope.current = new AbortController();
    sessionReadyRef.current = false; csrfTokenRef.current = ''; sessionActorIdRef.current = '';
    syncPushQueues.current.clear(); syncEpochs.current.clear(); lastPushedTurnsKey.current = '';
    setCsrfToken(''); setSessionActorId(''); setSessionReady(false); setDefaultActor(false);
    setSessionFailureState(null); setSessionError(''); setSessionDialogOpen(false);
    setSyncConflicts([]); setDismissedConflictIds([]); setConflictNotice(''); setSyncStatus('');
  }, [csrfTokenRef, sessionReadyRef, sessionActorIdRef]);

  useEffect(() => {
    if (staticDemo) return;
    const refresh = async () => {
      if (rotating.current || !sessionReadyRef.current) return;
      rotating.current = true;
      const scope = sessionScope.current;
      try {
        const probe = await checkSession();
        if (scope.signal.aborted) return;
        if (probe?.authenticated && probe.actorId === sessionActorIdRef.current && probe.csrfToken !== csrfTokenRef.current) {
          csrfTokenRef.current = probe.csrfToken; setCsrfToken(probe.csrfToken);
          setSyncStatus('会话已刷新，请重试刚才的操作。');
          setFeedback('会话已刷新，请重试刚才的操作。');
          return;
        }
        resetSession(); setMenuOpen(false); setSettingsOpen(false);
        if (probe && !probe.authenticated) setSessionRequiresCode(probe.requiresCode);
        setSessionError('会话已过期或身份已切换，请重新登录。'); setSessionDialogOpen(true);
      } finally { rotating.current = false; }
    };
    window.addEventListener?.('morrow:session-invalid', refresh);
    return () => window.removeEventListener?.('morrow:session-invalid', refresh);
  }, [resetSession, setMenuOpen, setSettingsOpen]);

  useEffect(() => {
    let active = true;
    if (!staticDemo) {
      void Promise.all([
        fetch('/api/health').then((r) => r.ok ? r.json() as Promise<Health> : null).catch(() => null),
        fetch('/api/client-config').then((r) => r.ok ? r.json() as Promise<ClientConfig> : null).catch(() => null),
      ]).then(([h, c]) => { if (active) { setHealth(h); setClientConfig(c); } });
      void (async () => {
        try {
          const probe = await checkSession();
          if (!active) return;
          if (probe?.authenticated) {
            setDefaultActor(probe.defaultActor === true);
            setCsrfToken(probe.csrfToken); setSessionActorId(probe.actorId);
            setSessionReady(true); setSessionError(''); setSessionFailureState(null);
            setSessionRequiresCode(!probe.localRequest);
            return;
          }
          // Explicit logout must survive a reload, including on passwordless loopback.
          try { if (localStorage.getItem('morrow.session.signed-out')) {
            setSessionRequiresCode(probe?.requiresCode ?? true); return;
          } } catch { /* localStorage optional */ }
          if (probe && probe.requiresCode) {
            // LAN guest without cookie: show password prompt in guide mode (empty error), never POST an empty code.
            setCsrfToken(''); setSessionActorId(''); setSessionReady(false);
            setSessionRequiresCode(true); setSessionError(''); setSessionFailureState(null);
            setSessionDialogOpen(true);
            return;
          }
          if (probe && !probe.requiresCode) {
            // Loopback local request: passwordless POST (never rate-limited by INSTANCE_CODE validation).
            setSessionRequiresCode(false);
            const result = await createSession('');
            if (!active) return;
            if (result.ok) {
              setDefaultActor(result.session.defaultActor ?? true);
              setCsrfToken(result.session.csrfToken); setSessionActorId(result.session.actorId);
              setSessionReady(true); setSessionError(''); setSessionFailureState(null);
            } else {
              setCsrfToken(''); setSessionActorId(''); setSessionReady(false);
              setSessionFailureState(result.failure); setSessionError(sessionFailureText(result.failure));
              if (shouldPromptSessionForm(result.failure)) setSessionDialogOpen(true);
            }
            return;
          }
          // Gateway unreachable: stay quietly offline, do not pop a misleading password error.
          setSessionReady(false);
        } catch { if (active) setSessionReady(false); }
      })();
    }
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const bumpSyncEpoch = (tripId: string) => syncEpochs.current.set(tripId, (syncEpochs.current.get(tripId) ?? 0) + 1);

  // Manual and automatic pushes share a FIFO. Do not collapse successive viewer edits:
  // their domain commands depend on monotonically increasing entity versions.
  const scheduleSyncPush = useCallback((target: TripDocument, manual = false) => {
    if (staticDemo || !sessionReadyRef.current) return Promise.resolve();
    const tripId = target.id;
    const epoch = syncEpochs.current.get(tripId) ?? 0;
    const { signal } = sessionScope.current;
    const valid = () => !signal.aborted && sessionReadyRef.current && (syncEpochs.current.get(tripId) ?? 0) === epoch;
    const previous = syncPushQueues.current.get(tripId) ?? Promise.resolve();
    const next = previous.then(async () => {
      const token = csrfTokenRef.current;
      if (!valid() || !token) return;
      const actor = defaultActor ? resolveActorId(target.core, sessionActorIdRef.current) : sessionActorIdRef.current;
      const member = target.core.trip.members.find(m => m.active && m.actorId === actor);
      if (!member && actor) { setSyncStatus('当前身份不是行程成员，本地修改未上传。'); return; }
      const viewer = member?.role === 'viewer';
      try {
        const outcome = viewer ? await pushViewerChanges(target, actor, token, signal) : await pushSyncTripAfterApply(forSyncActor(target, actor || target.core.trip.creatorId), token, signal);
        if (!valid()) return;
        if (outcome.status === 'synced') {
          setSyncConflicts(items => items.filter(item => item.tripId !== tripId));
          setDismissedConflictIds(items => items.filter(id => id !== tripId));
          setSyncStatus(`${manual ? '已推送当前行程到云端' : '已同步到云端'}（版本 r${outcome.revision}）`);
          return;
        }
        const deleted = outcome.currentRevision === null;
        const remote = deleted ? null : await pullSyncTrip(tripId, csrfTokenRef.current, signal).then(r => r.document).catch(() => null);
        if (!valid()) return;
        const entry: SyncConflictItem = {
          tripId, kind: 'push', local: target, remote, remoteRevision: outcome.currentRevision,
          message: deleted ? '云端行程已删除。本地更改仍在此设备，可以另存副本。' : '云端行程与本地版本存在分歧，双方均未覆盖。',
        };
        setSyncConflicts(items => [...items.filter(item => item.tripId !== tripId), entry]);
        setDismissedConflictIds(items => items.filter(id => id !== tripId));
        setSyncStatus('存在行程分歧，请选择非破坏性处理方式');
      } catch (e) {
        if (valid()) setSyncStatus((e as { code?: string }).code === 'NOT_AUTHORIZED'
          ? '当前成员无权推送该行程，请检查身份和权限。' : '本地更改已保存；云端同步暂未成功');
      }
    });
    syncPushQueues.current.set(tripId, next);
    void next.finally(() => { if (syncPushQueues.current.get(tripId) === next) syncPushQueues.current.delete(tripId); });
    return next;
  }, [csrfTokenRef, sessionReadyRef, sessionActorIdRef, defaultActor]);

  useEffect(() => {
    if (staticDemo || !doc?.id || !sessionReady || !csrfToken) return;
    const tripId = doc.id;
    // Only treat turnsRef.current as this trip's baseline when turnsDocId is strictly bound to it.
    if (turnsDocId.current !== tripId) return;
    const baseline = turnsRef.current;
    const controller = new AbortController();
    let cancelled = false;
    void restoreConversationFromSync(tripId, csrfToken, baseline, controller.signal).then((result) => {
      if (cancelled || controller.signal.aborted || !result.turns || turnsDocId.current !== tripId || currentTrip.current?.id !== tripId) return;
      const nowTurns = turnsRef.current;
      if (JSON.stringify(turnsToSyncMessages(nowTurns)) !== JSON.stringify(turnsToSyncMessages(baseline))) return;
      const next = result.turns.map(turn => ({ question: turn.question, reply: turn.reply, detail: turn.detail ?? '' }));
      setTurns(next);
      saveLocalTurns(tripId, next);
      if (next.length) setSyncStatus('已从云端会话恢复历史对话');
    });
    return () => { cancelled = true; controller.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.id, sessionReady, csrfToken]);

  // Debounced conversation sync after a completed turn (no-op when already synced via gateway run).
  useEffect(() => {
    if (staticDemo || !doc?.id || !sessionReady || !csrfToken || busy || !turns.length) return;
    if (turnsDocId.current !== doc.id || turnsRef.current !== turns) return;
    const last = turns.at(-1)!;
    if (!last.reply.trim()) return;
    const key = `${doc.id}:${turns.length}:${last.reply.length}:${last.reply.slice(-32)}`;
    if (lastPushedTurnsKey.current === key) return;
    const tripId = doc.id;
    const snapshot = turns;
    const timer = window.setTimeout(() => {
      if (turnsDocId.current !== tripId || currentTrip.current?.id !== tripId) return;
      lastPushedTurnsKey.current = key;
      if (sessionReadyRef.current) void pushConversationAfterTurn(tripId, snapshot, csrfTokenRef.current, sessionScope.current.signal);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [turns, busy, doc?.id, sessionReady, csrfToken]);

  const openSessionDialog = (presetError?: string) => {
    setSettingsOpen(false); setMenuOpen(false);
    setSessionError(presetError ?? '');
    setSessionDialogOpen(true);
  };

  const submitSessionLogin = async (code: string, actorId: string) => {
    if (sessionBusy) return;
    setSessionBusy(true); setSessionError('');
    const result = await createSession(code, actorId);
    setSessionBusy(false);
    if (result.ok) {
      resetSession();
      try { localStorage.removeItem('morrow.session.signed-out'); } catch { /* optional */ }
      setDefaultActor(result.session.defaultActor ?? !actorId.trim());
      setCsrfToken(result.session.csrfToken); setSessionActorId(result.session.actorId);
      setSessionReady(true); setSessionFailureState(null); setSessionDialogOpen(false);
      setSyncStatus('局域网会话已连接');
      setFeedback('已连接局域网会话');
      return;
    }
    setSessionFailureState(result.failure);
    if (!sessionReady) { setSessionActorId(''); setCsrfToken(''); }
    setSessionError(sessionFailureText(result.failure));
  };

  const pullCloudTrips = async () => {
    if (staticDemo || !store || !sessionReady || !csrfToken || syncBusy) return;
    setMenuOpen(false); setSyncBusy(true); setSyncStatus('正在从云端拉取并合并行程…');
    try {
      const { signal } = sessionScope.current;
      const summary = await pullAndMergeSyncTrips(store, csrfTokenRef.current, signal);
      const all = await store.list();
      if (signal.aborted) return;
      setTrips(all);
      const current = currentTrip.current;
      if (current) {
        const fresh = all.find(item => item.id === current.id);
        if (fresh && fresh.revision !== current.revision && !summary.conflicts.some(item => item.tripId === current.id)) {
          currentTrip.current = fresh; setDoc(fresh); setLastOp(null);
        }
      }
      if (summary.conflicts.length) {
        setSyncConflicts(items => [...items.filter(i => !summary.conflicts.some(n => n.tripId === i.tripId)), ...summary.conflicts]);
        setDismissedConflictIds([]);
      }
      setSyncStatus(`云端拉取完成：新增 ${summary.added} 项、更新 ${summary.updated} 项、一致 ${summary.unchanged} 项` +
        (summary.conflicts.length ? `；${summary.conflicts.length} 项因本地未同步修改未覆盖` : ''));
    } catch {
      setSyncStatus('拉取云端行程未完成，本地数据未改动');
    } finally { setSyncBusy(false); }
  };

  const pushCurrentToCloud = async () => {
    if (staticDemo || !doc || !sessionReady || !csrfToken || syncBusy) return;
    setMenuOpen(false); setSyncBusy(true); setSyncStatus('正在推送当前行程…');
    try { await scheduleSyncPush(currentTrip.current?.id === doc.id ? currentTrip.current : doc, true); }
    finally { setSyncBusy(false); }
  };

  const logout = async () => {
    if (sessionBusy || syncBusy || !sessionReady) return;
    setSessionBusy(true);
    try {
      await endSession(csrfTokenRef.current);
      resetSession(); setMenuOpen(false);
      try { localStorage.setItem('morrow.session.signed-out', '1'); } catch { /* optional */ }
      setSyncStatus('已退出登录。本机离线行程仍保留。');
    } catch (e) { setSyncStatus(errText(e)); }
    finally { setSessionBusy(false); }
  };

  const actor = doc && sessionReady ? (defaultActor ? resolveActorId(doc.core, sessionActorId) : sessionActorId) : '';
  const role = doc?.core.trip.members.find(m => m.active && m.actorId === actor)?.role;
  const isOwner = role === 'owner';
  const removeRemoteTrip = async (trip: TripDocument) => {
    const id = trip.id;
    const { signal } = sessionScope.current;
    if (isOwner && !sessionReadyRef.current) throw new Error('会话已失效，请重新登录。');
    await syncPushQueues.current.get(id);
    signal.throwIfAborted();
    bumpSyncEpoch(id);
    const known = readSyncRevisions()[id];
    if (isOwner && sessionReadyRef.current) {
      if (known === undefined) {
        // Missing metadata is not permission to blind-delete an existing cloud copy.
        try { await pullSyncTrip(id, csrfTokenRef.current, signal); }
        catch (e) { if ((e as { code?: string }).code !== 'TRIP_NOT_FOUND') throw e; removeConflict(id); return; }
        throw new Error('请先拉取并核对云端版本，再确认删除。');
      }
      await deleteSyncTrip(id, known, csrfTokenRef.current);
    }
    removeConflict(id);
  };

  const changeMember = async (actorId: string, nextRole: 'viewer' | 'editor' | null) => {
    if (!doc || !isOwner || !store || !sessionReady || syncBusy) throw new Error('请先以行程所有者身份登录。');
    const { signal } = sessionScope.current;
    setSyncBusy(true);
    try {
      await syncPushQueues.current.get(doc.id);
      signal.throwIfAborted();
      if (currentTrip.current?.id !== doc.id || currentTrip.current.revision !== doc.revision) throw new Error('行程已更新，请重新确认成员。');
      const known = readSyncRevisions()[doc.id];
      if (known === undefined || readTripSyncMeta(doc.id).lastSyncedHash !== tripSyncSignature(doc)) {
        throw new Error('请先推送当前行程，确认同步成功后再管理成员。');
      }
      const result = await updateSyncMember(doc.id, actorId, nextRole, known, csrfTokenRef.current);
      signal.throwIfAborted();
      // Only accept the membership delta; do not replace private fields with another projection.
      const next = { ...doc, core: { ...doc.core, trip: result.document.core.trip, localRevision: result.document.core.localRevision } };
      const saved = await store.save(next, { expectedRevision: doc.revision, opId: opId() });
      markTripSynced(doc.id, saved, result.revision);
      setTrips(items => items.map(t => t.id === saved.id ? saved : t));
      if (currentTrip.current?.id === saved.id) {
        currentTrip.current = saved; setDoc(saved); setLastOp(null); setProposal(null);
      }
      setSyncStatus('成员权限已更新');
    } finally { setSyncBusy(false); }
  };

  const activeConflict = syncConflicts.find(item => !dismissedConflictIds.includes(item.tripId));
  const removeConflict = (tripId: string) => {
    setSyncConflicts(items => items.filter(item => item.tripId !== tripId));
    setConflictNotice('');
  };
  const latestLocalForConflict = async (item: SyncConflictItem): Promise<TripDocument | null> => {
    const fromStore = store ? await store.get(item.tripId) : undefined;
    return fromStore ?? item.local ?? null;
  };
  const handleConflictAdoptRemote = async () => {
    if (!activeConflict || activeConflict.remoteRevision === null || !store || !csrfToken || conflictBusy) return;
    const item = activeConflict;
    setConflictBusy(true); setConflictNotice('');
    try {
      bumpSyncEpoch(item.tripId);
      const saved = await adoptRemoteTrip(store, item.tripId, csrfTokenRef.current, sessionScope.current.signal);
      setTrips(await store.list());
      if (currentTrip.current?.id === item.tripId) { currentTrip.current = saved; setDoc(saved); setLastOp(null); setProposal(null); }
      removeConflict(item.tripId);
      setFeedback('已采用云端版本更新本地行程'); setSyncStatus('已采用云端版本');
    } catch (e) {
      setConflictNotice(`采用云端版本未完成：${errText(e)}`);
    } finally { setConflictBusy(false); }
  };
  const handleConflictSaveCopy = async () => {
    if (!activeConflict || !store || conflictBusy) return;
    const item = activeConflict;
    setConflictBusy(true); setConflictNotice('');
    try {
      const local = await latestLocalForConflict(item);
      if (!local) throw new Error('本地找不到该行程数据，请改用「采用云端版本」。');
      const copy = await saveLocalTripCopy(store, local, opId());
      setTrips(await store.list());
      removeConflict(item.tripId);
      currentTrip.current = copy;
      setDoc(copy); setLastOp(null); setProposal(null);
      setDayId(copy.core.days[0]?.id ?? '');
      setFeedback(`已另存并切换到独立副本（${copy.request.city || '行程'}）`);
      setSyncStatus('已切到新副本；原行程仍与云端分歧（原行程与云端均未被覆盖，可在「我的行程」切回处理）');
    } catch (e) {
      setConflictNotice(`另存副本未完成：${errText(e)}`);
    } finally { setConflictBusy(false); }
  };
  const handleConflictOverwriteCloud = async () => {
    if (!activeConflict || activeConflict.remoteRevision === null || !csrfToken || conflictBusy) return;
    const item = activeConflict;
    setConflictBusy(true); setConflictNotice('');
    try {
      const local = await latestLocalForConflict(item);
      if (!local) throw new Error('本地找不到该行程数据。');
      const caller = defaultActor ? resolveActorId(local.core, sessionActorId) : sessionActorId;
      if (!local.core.trip.members.some(m => m.active && m.actorId === caller && m.role !== 'viewer')) {
        throw new Error('当前成员没有覆盖云端的权限。');
      }
      const outcome = await overwriteCloudTrip(forSyncActor(local, caller), csrfTokenRef.current, sessionScope.current.signal);
      if (outcome.status === 'synced') {
        bumpSyncEpoch(item.tripId);
        removeConflict(item.tripId);
        setFeedback('已用本地版本覆盖云端行程'); setSyncStatus(`已覆盖云端（版本 r${outcome.revision}）`);
      } else {
        setSyncConflicts(items => items.map(entry => entry.tripId === item.tripId ? { ...entry, remoteRevision: outcome.currentRevision } : entry));
        setConflictNotice('确认覆盖期间云端再次发生变化，已停止覆盖以保护双方数据，请重新确认或另存副本。');
      }
    } catch (e) {
      setConflictNotice(`覆盖云端未完成：${errText(e)}`);
    } finally { setConflictBusy(false); }
  };
  const handleConflictExportLocal = async () => {
    if (!activeConflict) return;
    const local = await latestLocalForConflict(activeConflict);
    if (!local) { setConflictNotice('本地找不到可导出的行程数据。'); return; }
    download(`${local.request.city || 'morrow'}-本地备份.json`, exportBackup(local), 'application/json');
    setConflictNotice('本地 JSON 备份已导出。请继续选择后续处理方式。');
  };

  const serverAvailable = !staticDemo && health !== null && health.serverAvailable !== false;
  const syncStatusSummary: SyncStatusSummary = {
    serverAvailable, sessionReady, sessionActorId, syncBusy: syncBusy || sessionBusy, statusText: syncStatus, pendingConflicts: syncConflicts.length,
  };

  return {
    health, clientConfig, csrfToken, sessionReady, sessionActorId, sessionRequiresCode,
    sessionDialogOpen, sessionBusy, sessionError, sessionFailureState,
    syncBusy, syncStatus, syncConflicts, dismissedConflictIds, conflictBusy, conflictNotice,
    serverAvailable, syncStatusSummary, activeConflict, scheduleSyncPush,
    defaultActor, isOwner, changeMember, removeRemoteTrip, logout, openSessionDialog, submitSessionLogin, pullCloudTrips, pushCurrentToCloud,
    handleConflictAdoptRemote, handleConflictSaveCopy, handleConflictOverwriteCloud, handleConflictExportLocal,
    setSessionDialogOpen, setDismissedConflictIds, setConflictNotice,
  };
}

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { exportBackup, type TripDocument } from '@morrow/web-core';
import { createSession, checkSession, sessionFailureText, shouldPromptSessionForm, type SessionFailure } from '../providers/session';
import {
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
  const pendingSyncDocs = useRef(new Map<string, TripDocument>());
  const syncEpochs = useRef(new Map<string, number>());
  const lastPushedTurnsKey = useRef('');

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
            setCsrfToken(probe.csrfToken); setSessionActorId(probe.actorId);
            setSessionReady(true); setSessionError(''); setSessionFailureState(null);
            setSessionRequiresCode(!probe.localRequest);
            return;
          }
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

  const scheduleSyncPush = useCallback((document: TripDocument) => {
    if (staticDemo || !sessionReadyRef.current || !csrfTokenRef.current) return;
    pendingSyncDocs.current.set(document.id, document);
    const tripId = document.id;
    const token = csrfTokenRef.current;
    const epoch = syncEpochs.current.get(tripId) ?? 0;
    const previous = syncPushQueues.current.get(tripId) ?? Promise.resolve();
    const next = previous.then(async () => {
      if (!sessionReadyRef.current || (syncEpochs.current.get(tripId) ?? 0) !== epoch) return;
      const target = pendingSyncDocs.current.get(tripId) ?? document;
      try {
        const outcome = await pushSyncTripAfterApply(target, token);
        if (outcome.status === 'synced') {
          if (pendingSyncDocs.current.get(tripId) === target) pendingSyncDocs.current.delete(tripId);
          setSyncStatus(`已同步到云端（版本 r${outcome.revision}）`);
        } else {
          const remote = await pullSyncTrip(tripId, token).then(result => result.document).catch(() => null);
          setSyncConflicts(items => {
            const entry: SyncConflictItem = {
              tripId, kind: 'push', local: target, remote, remoteRevision: outcome.currentRevision,
              message: '云端行程已被其他设备更新，与你的本地修改存在分歧。本地修改已保留，未被覆盖。',
            };
            return items.some(item => item.tripId === tripId) ? items.map(item => item.tripId === tripId ? entry : item) : [...items, entry];
          });
          setSyncStatus('云端行程有其他设备更新，存在分歧待处理');
        }
      } catch {
        setSyncStatus('本地更改已保存；云端同步暂未成功');
      }
    }).catch(() => undefined);
    syncPushQueues.current.set(tripId, next);
  }, []);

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
      void pushConversationAfterTurn(tripId, snapshot, csrfToken);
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
      setCsrfToken(result.session.csrfToken); setSessionActorId(result.session.actorId);
      setSessionReady(true); setSessionFailureState(null); setSessionDialogOpen(false);
      setSyncStatus('局域网会话已连接');
      setFeedback('已连接局域网会话');
      return;
    }
    setSessionFailureState(result.failure);
    setSessionReady(false); setCsrfToken('');
    setSessionError(sessionFailureText(result.failure));
  };

  const pullCloudTrips = async () => {
    if (staticDemo || !store || !sessionReady || !csrfToken || syncBusy) return;
    setMenuOpen(false); setSyncBusy(true); setSyncStatus('正在从云端拉取并合并行程…');
    try {
      const summary = await pullAndMergeSyncTrips(store, csrfToken);
      const all = await store.list();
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
    try {
      const outcome = await pushSyncTripAfterApply(currentTrip.current?.id === doc.id ? currentTrip.current : doc, csrfToken);
      if (outcome.status === 'synced') {
        pendingSyncDocs.current.delete(doc.id);
        setSyncStatus(`已推送当前行程到云端（版本 r${outcome.revision}）`);
      } else {
        const remote = await pullSyncTrip(doc.id, csrfToken).then(result => result.document).catch(() => null);
        const entry: SyncConflictItem = {
          tripId: doc.id, kind: 'push', local: doc, remote, remoteRevision: outcome.currentRevision,
          message: '云端行程与本地版本存在分歧，未覆盖远端或本地。请选择处理方式。',
        };
        setSyncConflicts(items => items.some(item => item.tripId === doc.id) ? items.map(item => item.tripId === doc.id ? entry : item) : [...items, entry]);
        setDismissedConflictIds(items => items.filter(id => id !== doc.id));
        setSyncStatus('存在行程分歧，请选择非破坏性处理方式');
      }
    } catch {
      setSyncStatus('推送未完成（本地行程未受影响）');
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
    if (!activeConflict || !store || !csrfToken || conflictBusy) return;
    const item = activeConflict;
    setConflictBusy(true); setConflictNotice('');
    try {
      bumpSyncEpoch(item.tripId); pendingSyncDocs.current.delete(item.tripId);
      const saved = await adoptRemoteTrip(store, item.tripId, csrfToken);
      setTrips(await store.list());
      if (currentTrip.current?.id === item.tripId) { setDoc(saved); setLastOp(null); setProposal(null); }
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
    if (!activeConflict || !csrfToken || conflictBusy) return;
    const item = activeConflict;
    setConflictBusy(true); setConflictNotice('');
    try {
      const local = await latestLocalForConflict(item);
      if (!local) throw new Error('本地找不到该行程数据。');
      const outcome = await overwriteCloudTrip(local, csrfToken);
      if (outcome.status === 'synced') {
        bumpSyncEpoch(item.tripId); pendingSyncDocs.current.delete(item.tripId);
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
    serverAvailable, sessionReady, sessionActorId, syncBusy, statusText: syncStatus, pendingConflicts: syncConflicts.length,
  };

  return {
    health, clientConfig, csrfToken, sessionReady, sessionActorId, sessionRequiresCode,
    sessionDialogOpen, sessionBusy, sessionError, sessionFailureState,
    syncBusy, syncStatus, syncConflicts, dismissedConflictIds, conflictBusy, conflictNotice,
    serverAvailable, syncStatusSummary, activeConflict, scheduleSyncPush,
    openSessionDialog, submitSessionLogin, pullCloudTrips, pushCurrentToCloud,
    handleConflictAdoptRemote, handleConflictSaveCopy, handleConflictOverwriteCloud, handleConflictExportLocal,
    setSessionDialogOpen, setDismissedConflictIds, setConflictNotice,
  };
}

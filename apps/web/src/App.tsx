import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import {
  ArrowDown, ArrowRight, ArrowUp, CalendarDays, Check, ChevronDown, CircleAlert, Clock3, Compass,
  Download, Edit3, FilePlus2, Flag, Footprints, HardDrive, MessageCircle, Lock, LockOpen, Map as MapIcon, MapPin,
  Unplug, Plus, Route, Search, Settings2, Ticket, Trash2, Undo2, Upload, Users,
  Volume2, VolumeX, Wallet, X,
} from 'lucide-react';
import {
  applyChanges, reviewWithExceptions, createId, createSampleTrip, createTripDocument, exportBackup, exportMarkdown,
  importBackup, isLocked, protectedAnchorFindings, publicTripDocument, readProtection, reusableTransit, routeLegAt, validatePlan,
  amountText, currencyUnit, DEFAULT_CURRENCY, DEFAULT_TIME_ZONE, displayMoney, localInstant, parseAmount, tripClock, resolveActorId,
} from '@morrow/web-core';
import type { PlanChange, PlanProposal, PlaceCandidate, ProtectionReason, TripDocument, TripRequest, ValidationFinding, ValidationResult } from '@morrow/web-core';
import { openTripStore } from '@morrow/web-store';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { NativeDialog } from '@/components/native-dialog';
import { BrandMark } from '@/components/brand-mark';
import { RouteSliceArt, StampArt, TicketStubArt } from '@/components/paper-art';
import { CursorLayer } from '@/ui/cursor-layer';
import { observeReveal, observeTimeline } from '@/ui/scroll-stage';
import { tactileSound } from '@/ui/tactile-sound';
import TripSetup from '@/trip-setup/TripSetup';
import type { SetupTab } from '@/trip-setup/draft';
import { buildImportedTrip, type ImportedTripInput } from '@/trip-import/build';
import ConnectionDrawer from './connections/ConnectionDrawer';
import { CONNECTIONS_KEY, hasMap, hasModel, readConnections, readSavedConnections, type Connections } from './connections/config';
import { testConnections, planInBrowser } from './providers/browser';
import { gatewayRequest, planViaGateway } from './providers/gateway';
import {
  adoptRemoteTrip, overwriteCloudTrip, pullAndMergeSyncTrips, pullSyncTrip, pushConversationAfterTurn,
  pushSyncTripAfterApply, restoreConversationFromSync, saveLocalTripCopy, turnsToSyncMessages, type SyncConflictItem,
} from './providers/sync';
import { checkSession, createSession, sessionFailureText, shouldPromptSessionForm, type SessionFailure } from './providers/session';
import { SessionDialog } from './sync/SessionDialog';
import { SyncConflictDialog } from './sync/SyncConflictDialog';
import { ConnectionSessionPanel, TripMenuSyncGroup, type SyncStatusSummary } from './sync/SyncStatusControls';
import { listGatewayAgentRuns, pullGatewayRunTrace } from './providers/trace';
import { normalizeBrowserRunTrace, type BrowserTraceRecord } from './conversation/trace-format';
import type { TraceSource } from './conversation/TracePanel';
import { ChecklistsPanel, PrivateNotesSection, UnscheduledPoolSection } from './planning/WorkbenchCollections';
import type { OnlineMapConfig } from './providers/online-map';
import { searchPlaces as searchAmap, estimateRoute, NetworkError } from './providers/amap';
import BookingDialog, { BookingLinks } from './booking/BookingDialog';
import { Count, EditionCover, EditionPicker, EditionStage, RailPrint, useEdition, useReadingProgress, type Edition } from './editions/Edition';
import { cities, cityIds, islandCity, type City } from './island3d/cities';
import { Conversation, type Turn } from './conversation/Conversation';
import { describeChanges, type ReviewTarget } from './conversation/diff';
import { offlinePlan, selectAlternativeProposal, validatePreview } from './conversation/suggestions';

const Discovery = lazy(() => import('./family-discovery/Discovery.tsx'));
const Repair = lazy(() => import('./family-repair/Repair.tsx'));
const ConflictReplay = lazy(() => import('./family-repair/ConflictReplay.tsx'));
const staticDemo = import.meta.env.MODE === 'demo';

type Pane = 'itinerary' | 'map' | 'assistant';
type Health = { ready: boolean; serverAvailable?: boolean; modelConfigured: boolean; mapConfigured: boolean; liveEnabled: boolean; quotaConfirmed: boolean; model: string; reasons: string[] };
type ClientConfig = { amapJsKey: string | null; amapServiceHost: string };
type TripStore = Awaited<ReturnType<typeof openTripStore>>;
type StoreOp = { expectedRevision: number | null; opId: string };
type MapSdk = { Map: new (el: HTMLElement, options: Record<string, unknown>) => { destroy(): void; setFitView?(overlays?: unknown[]): void; add?(overlays: unknown[]): void; remove?(overlays: unknown[]): void }; Marker: new (options: Record<string, unknown>) => unknown; Polyline: new (options: Record<string, unknown>) => unknown; Pixel: new (x: number, y: number) => unknown };
declare global { interface Window { AMap?: MapSdk; AMapLoader?: { load(options: { key: string; version: string }): Promise<MapSdk> }; _AMapSecurityConfig?: { serviceHost: string }; } }

const opId = () => createId('op');
const CODE_EXACT = /^[A-Z]{1,3}\d{1,4}$/;
const withCodes = (text: string) => text.split(/([A-Z]{1,3}\d{1,4})/g).map((part, index) => CODE_EXACT.test(part)
  ? <span key={index} className="num title-code">{part}</span>
  : part);
const placeSourceLabel = (source?: PlaceCandidate) => source?.provenance === 'AMAP' ? '高德' : source?.provenance === 'USER' ? '自填' : source?.provenance === 'SYNTHETIC' ? '合成' : '来源未知';
const placeFresh = (source: PlaceCandidate | undefined, dayDate: string) => Boolean(source && (!source.applicableDate || source.applicableDate === dayDate) && source.retrievedAt && source.expiresAt && Date.parse(source.expiresAt) > Date.now());
const placeFreshness = (source: PlaceCandidate | undefined, dayDate: string) => !source ? '来源未知'
  : source.applicableDate && source.applicableDate !== dayDate ? '日期不符'
    : !source.retrievedAt || !source.expiresAt ? '时效未知' : placeFresh(source, dayDate) ? '有效' : '已过期';
const itineraryDate = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });
const dateLabel = (date: string) => itineraryDate.format(new Date(`${date}T12:00:00`));
function loadSavedTurns(tripId: string): Turn[] {
  try {
    const raw = localStorage.getItem(`morrow.turns.${tripId}`);
    const parsed = raw ? JSON.parse(raw) as unknown : null;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(item => item && typeof item === 'object' && typeof (item as Turn).question === 'string' && typeof (item as Turn).reply === 'string')
      .slice(-16) as Turn[];
  } catch { return []; }
}
function saveLocalTurns(tripId: string, turns: Turn[]) {
  try { localStorage.setItem(`morrow.turns.${tripId}`, JSON.stringify(turns.slice(-16))); } catch { /* Storage is optional. */ }
}
function errText(error: unknown) {
  if (!(error instanceof Error)) return '暂时无法完成，请重试。';
  if (error.message === 'STALE_REVISION' || error.message === 'CONFLICT') return '行程版本已更新或建议已过期，请刷新后重试。';
  if (error.message === 'PROPOSAL_REJECTED') return '规则复核未通过，已保留原行程。';
  return error.message;
}
const INPUT_REQUIRED_CODES = new Set(['PROPOSAL_MISSING', 'USER_CHOICE_REQUIRED']);
const requiresUserInput = (proposal: PlanProposal) => proposal.changes.length === 0 || proposal.validation.findings.some((finding) => INPUT_REQUIRED_CODES.has(finding.code));
const PROTECTION_REASON_LABELS: Record<ProtectionReason, string> = {
  booking: '已预订', transit: '已订交通', appointment: '已预约', completed: '已完成', manual: '手动锁定',
};
type FocusTarget = { kind: 'visit' | 'route' | 'trip'; id: string };
type ReviewFocus = { source: 'proposal' | 'trip'; item: ReviewTarget };
const escapeSelector = (value: string) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(value) : value);

export default function App() {
  const edition = useEdition();
  const { view } = edition;
  const [focusedStop, setFocusedStop] = useState('');
  const [store, setStore] = useState<TripStore | null>(null);
  const [trips, setTrips] = useState<TripDocument[]>([]);
  const [doc, setDoc] = useState<TripDocument | null>(null);
  const resumeTrip = useRef<TripDocument | null>(null);
  const currentTrip = useRef(doc);
  currentTrip.current = doc;
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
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
  const [dayId, setDayId] = useState('');
  const [rightView, setRightView] = useState<'map' | 'assistant' | null>(null);
  const [connections, setConnections] = useState(readConnections);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [bookingId, setBookingId] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [alternatives, setAlternatives] = useState<PlanProposal[]>([]);
  const turnsDocId = useRef<string | undefined>(undefined);
  const [pinned, setPinned] = useState<ReviewFocus | null>(null);
  const [hovered, setHovered] = useState<ReviewFocus | null>(null);
  const [useGateway, setUseGateway] = useState(false);
  const [offerGateway, setOfferGateway] = useState(false);
  const [searching, setSearching] = useState(false);
  const searchController = useRef<AbortController | null>(null);
  const routeController = useRef<AbortController | null>(null);
  const [mobilePane, setMobilePane] = useState<Pane>('itinerary');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [routeBusy, setRouteBusy] = useState(false);
  const [mapStatus, setMapStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [runStatus, setRunStatus] = useState('');
  const [proposal, setProposal] = useState<PlanProposal | null>(null);
  const [feedback, setFeedback] = useState('');
  const [createTab, setCreateTab] = useState<SetupTab | null>(null);
  const [familyPane, setFamilyPane] = useState<'discovery' | 'repair' | 'replay' | null>(null);
  const [trace, setTrace] = useState<string[]>([]);
  const [localTraceRuns, setLocalTraceRuns] = useState<BrowserTraceRecord[]>([]);
  const [showEdit, setShowEdit] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [searchText, setSearchText] = useState('');
  const [places, setPlaces] = useState<PlaceCandidate[]>([]);
  const [manualPlace, setManualPlace] = useState('');
  const [importError, setImportError] = useState('');
  const [lastOp, setLastOp] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const [tempUnlocks, setTempUnlocks] = useState<string[]>([]);
  const pendingFocus = useRef<FocusTarget | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pendingAgentPrompt = useRef<string | null>(null);
  const [handoffTick, setHandoffTick] = useState(0);
  const mapHost = useRef<HTMLDivElement>(null);
  const mapRef = useRef<InstanceType<MapSdk['Map']> | null>(null);
  const activeRunId = useRef('');
  const fileRef = useRef<HTMLInputElement>(null);
  const pendingDiscovery = useRef<{ input: string; trip: TripDocument; operation: string } | null>(null);
  const [soundOn, setSoundOn] = useState(() => tactileSound.enabled);
  const [pulse, setPulse] = useState<{ id: string; kind: 'lock' | 'unlock' } | null>(null);
  const [entering, setEntering] = useState(false);
  const [shifting, setShifting] = useState(false);
  const pulseTimer = useRef<number | null>(null);
  const enterTimer = useRef<number | null>(null);
  const shiftTimer = useRef<number | null>(null);
  const visitListRef = useRef<HTMLOListElement>(null);
  const csrfTokenRef = useRef(csrfToken); csrfTokenRef.current = csrfToken;
  const sessionReadyRef = useRef(sessionReady); sessionReadyRef.current = sessionReady;
  const sessionActorIdRef = useRef(sessionActorId); sessionActorIdRef.current = sessionActorId;
  const turnsRef = useRef(turns); turnsRef.current = turns;
  const syncPushQueues = useRef(new Map<string, Promise<void>>());
  const pendingSyncDocs = useRef(new Map<string, TripDocument>());
  const syncEpochs = useRef(new Map<string, number>());
  const lastPushedTurnsKey = useRef('');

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
    return () => { active = false; abortRef.current?.abort(); mapRef.current?.destroy(); openedStore?.close(); };
    // The store is opened once for this app lifetime.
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
  const currentDay = doc?.core.days.find((d) => d.id === dayId) ?? doc?.core.days[0];
  const money = (minor: number) => displayMoney(minor, doc?.core.trip.currency ?? DEFAULT_CURRENCY);
  const clockLabel = (value: string) => tripClock(value, doc?.core.trip.timeZone ?? DEFAULT_TIME_ZONE);
  useReadingProgress(view, doc, dayId, mobilePane);
  useEffect(() => setFocusedStop(''), [doc?.id, dayId]);
  const activeStop = currentDay?.visitIds.includes(focusedStop) ? focusedStop : currentDay?.visitIds[0] ?? '';
  const currentDayDetails = currentDay && doc ? doc.dayDetails[currentDay.id] : undefined;
  const currentLegs = currentDayDetails?.legs ?? [];
  const missingLegs = (currentDay?.visitIds.length ?? 0) + 1 - currentLegs.length;
  const dayVisits = useMemo(() => currentDay ? currentDay.visitIds.map((id) => ({ visit: doc?.core.visits.find((v) => v.id === id), place: doc?.core.places.find((p) => p.id === doc.core.visits.find((v) => v.id === id)?.placeId) })).filter((v): v is { visit: NonNullable<typeof v.visit>; place: NonNullable<typeof v.place> } => Boolean(v.visit && v.place)) : [], [currentDay, doc]);
  const validation = doc ? validatePlan(doc) : null;
  const isSynthetic = Boolean(doc?.request.preferences.includes('SYNTHETIC PUBLIC SAMPLE'));
  const gatewayMap = Boolean(sessionReady && health?.mapConfigured && health.liveEnabled && health.quotaConfirmed);
  const gatewayModel = Boolean(sessionReady && health?.ready && health.modelConfigured && health.liveEnabled && health.quotaConfirmed);
  const directMap = hasMap(connections) && !useGateway;
  const directModel = hasModel(connections) && !useGateway;
  const canSearch = directMap || gatewayMap;
  const mapAvailable = Boolean(clientConfig?.amapJsKey && gatewayMap && !directMap && !directModel);
  const modeLabel = directModel && directMap ? '已配置连接' : directModel ? '模型已配置' : directMap ? '高德已配置'
    : gatewayModel || gatewayMap ? '本机网关' : '本地演示';
  const liveIsland = view === 'island' && !!doc && islandCity(doc.request.city) !== null;
  const assistantOpen = rightView === 'assistant' || (rightView === null && !dayVisits.length && !currentLegs.length);
  const changes = useMemo(() => doc && proposal ? describeChanges(doc, proposal.changes) : [], [doc, proposal]);
  const review = hovered ?? pinned;
  const previewing = Boolean(proposal && review?.source === 'proposal' && !busy && proposal.baseRevision === doc?.revision);
  const clearReview = () => { setPinned(null); setHovered(null); };
  const previewChanges = previewing ? changes.filter(change => !change.dayId || change.dayId === currentDay?.id) : [];
  const serverAvailable = !staticDemo && health !== null && health.serverAvailable !== false;
  const syncStatusSummary: SyncStatusSummary = {
    serverAvailable, sessionReady, sessionActorId, syncBusy, statusText: syncStatus, pendingConflicts: syncConflicts.length,
  };
  const loadGatewayRunsStable = useCallback(() => listGatewayAgentRuns(), []);
  const loadGatewayTraceStable = useCallback((runId: string) => pullGatewayRunTrace(runId), []);
  const normalizedLocalTraces = useMemo(() => {
    const forTrip = doc?.id ? localTraceRuns.filter(item => item.tripId === doc.id) : localTraceRuns;
    const extraSecrets = [connections.apiKey, connections.amapKey];
    return forTrip.map(record => normalizeBrowserRunTrace(record, extraSecrets));
  }, [localTraceRuns, doc?.id, connections.apiKey, connections.amapKey]);
  const traceSource: TraceSource = {
    gatewayReady: !staticDemo && Boolean(sessionReady && csrfToken),
    currentTripId: doc?.id,
    localRuns: normalizedLocalTraces,
    loadGatewayRuns: loadGatewayRunsStable,
    loadGatewayTrace: loadGatewayTraceStable,
  };
  const viewerActorId = doc ? resolveActorId(doc.core, sessionReady ? sessionActorId : undefined) : undefined;
  const effectiveActorForDoc = (target: TripDocument | null | undefined): string | undefined =>
    target ? resolveActorId(target.core, sessionReadyRef.current ? sessionActorIdRef.current : undefined) : undefined;

  useEffect(() => {
    if (!proposal) setTempUnlocks([]);
    clearReview();
  }, [proposal]);
  useEffect(clearReview, [doc?.id, doc?.revision]);

  useEffect(() => {
    turnsDocId.current = doc?.id;
    setTurns(doc ? loadSavedTurns(doc.id) : []); setPrompt(''); setTrace([]); setProposal(null); setAlternatives([]);
    setRightView(null); if (!pendingAgentPrompt.current) setMobilePane('itinerary');
    setBookingId(null); setPlaces([]); setSearchText(''); setManualPlace('');
    return () => { abortRef.current?.abort(); searchController.current?.abort(); routeController.current?.abort(); };
  }, [doc?.id]);
  useEffect(() => {
    if (doc && turnsDocId.current === doc.id) saveLocalTurns(doc.id, turns);
  }, [doc, turns]);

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

  // Restore conversation from gateway when opening a trip and local has no newer unsynced turns.
  useEffect(() => {
    if (staticDemo || !doc?.id || !sessionReady || !csrfToken) return;
    const tripId = doc.id;
    const baseline = turnsDocId.current === tripId ? turnsRef.current : loadSavedTurns(tripId);
    let cancelled = false;
    void restoreConversationFromSync(tripId, csrfToken, baseline).then((result) => {
      if (cancelled || !result.turns || turnsDocId.current !== tripId) return;
      const nowTurns = turnsRef.current;
      if (JSON.stringify(turnsToSyncMessages(nowTurns)) !== JSON.stringify(turnsToSyncMessages(baseline))) return;
      const next = result.turns.map(turn => ({ question: turn.question, reply: turn.reply, detail: turn.detail ?? '' }));
      setTurns(next);
      saveLocalTurns(tripId, next);
      if (next.length) setSyncStatus('已从云端会话恢复历史对话');
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.id, sessionReady, csrfToken]);

  // Debounced conversation sync after a completed turn (no-op when already synced via gateway run).
  useEffect(() => {
    if (staticDemo || !doc?.id || !sessionReady || !csrfToken || busy || !turns.length) return;
    const last = turns.at(-1)!;
    if (!last.reply.trim()) return;
    const key = `${doc.id}:${turns.length}:${last.reply.length}:${last.reply.slice(-32)}`;
    if (lastPushedTurnsKey.current === key) return;
    const tripId = doc.id;
    const snapshot = turns;
    const timer = window.setTimeout(() => {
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

  const switchConnections = (config: Connections, gateway = false) => {
    if (abortRef.current) cancelPlan();
    searchController.current?.abort(); routeController.current?.abort();
    setConnections(config); setUseGateway(gateway); setOfferGateway(false);
    setPlaces([]); setError(''); setProposal(null);
  };
  useEffect(() => {
    const reload = (event: StorageEvent) => {
      if (event.key !== null && event.key !== CONNECTIONS_KEY) return;
      const saved = readSavedConnections();
      if (saved.scope !== 'session') switchConnections(saved.config);
    };
    window.addEventListener('storage', reload);
    return () => window.removeEventListener('storage', reload);
  });

  useEffect(() => {
    if (!doc) return;
    return observeTimeline(visitListRef.current);
  }, [doc?.id, dayId, dayVisits.length]);

  const persist = useCallback(async (next: TripDocument, expectedRevision: number | null, operationId = opId()) => {
    if (!store) throw new Error('本地行程存储尚未就绪。');
    const saved = await store.save(next, { expectedRevision, opId: operationId } satisfies StoreOp);
    currentTrip.current = saved;
    setDoc(saved); setTrips(items => [saved, ...items.filter(item => item.id !== saved.id)]); setLastOp(null); setFeedback('已保存在此设备'); setError('');
    return saved;
  }, [store]);

  const saveEditsFor = useCallback(async (baseDoc: TripDocument, changes: PlanChange[]) => {
      if (busy) throw new Error('行程正在更新，请稍后重试。');
      if (!store) throw new Error('本地行程存储尚未就绪。');
      const operationId = opId();
      const saved = await store.apply(baseDoc.id, changes, { expectedRevision: baseDoc.revision, opId: operationId, actorId: effectiveActorForDoc(baseDoc) });
      currentTrip.current = saved;
      if (liveIsland && changes.some(change=>change.kind==='addVisit')) {
        const created=saved.core.visits.find(v=>!baseDoc.visitDetails[v.id] && v.dayId===currentDay?.id);
        if (created) setFocusedStop(created.id);
      }
      setDoc(saved); setTrips(items => items.map(item => item.id === saved.id ? saved : item)); setProposal(null); setLastOp(operationId); setFeedback('已保存在此设备'); setError('');
      scheduleSyncPush(saved);
      return saved;
  }, [busy, store, liveIsland, currentDay?.id, scheduleSyncPush]);

  const saveEdits = useCallback(async (changes: PlanChange[]) => {
    if (!doc || busy) throw new Error('行程正在更新，请稍后重试。');
    const base = currentTrip.current?.id === doc.id ? currentTrip.current : doc;
    await saveEditsFor(base, changes);
  }, [doc, busy, saveEditsFor]);

  const editQueue = useRef<Promise<boolean>>(Promise.resolve(true));
  const edit = (changes: PlanChange[]): Promise<boolean> => {
    const next = editQueue.current.then(async () => {
      try {
        const base = currentTrip.current;
        if (!base) throw new Error('尚未打开行程。');
        await saveEditsFor(base, changes);
        return true;
      } catch (e) { setError(errText(e)); return false; }
    });
    editQueue.current = next.catch(() => false);
    return next;
  };

  const setProtection = async (visitId: string, locked: boolean, reason?: ProtectionReason) => {
    if (!doc || !store || busy) return;
    const wasLocked = isLocked(doc.visitDetails[visitId]?.protection);
    try {
      const operationId = opId();
      const saved = await store.setProtection(doc.id, { kind: 'SET_STOP_PROTECTION', visitId, locked, reason }, { opId: operationId, expectedRevision: doc.revision });
      currentTrip.current = saved;
      setDoc(saved); setTrips(await store.list()); setLastOp(operationId);
      setProposal(null); setTempUnlocks([]);
      setFeedback(locked ? '已保护' : '已解除'); setError('');
      scheduleSyncPush(saved);
      if (wasLocked !== locked) {
        if (view === 'classic') tactileSound.play(locked ? 'lock' : 'unlock');
        else tactileSound.perform(view, locked ? 'lock' : 'unlock');
        flashPulse(visitId, locked ? 'lock' : 'unlock');
      }
    } catch (e) { setError(errText(e)); }
  };

  const unlockOnceAndRecompute = (visitId: string) => {
    if (!doc || !proposal || busy || !isLocked(doc.visitDetails[visitId]?.protection)) return;
    const approved = [...tempUnlocks, visitId];
    const candidate: PlanProposal = { ...proposal, validation: { status: 'DRAFT', findings: [] } };
    const checked = reviewWithExceptions(doc, candidate, approved);
    const validation: ValidationResult = checked.ok ? checked.validation : { status: 'CONFLICT', findings: checked.findings };
    setTempUnlocks(approved);
    setProposal({ ...candidate, validation });
    setError('');
  };

  const discardKeepingProtection = () => {
    setProposal(null); setAlternatives([]); setTempUnlocks([]); updateTurn({ status: '已保留原安排' });
  };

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
      const { createFamilySample } = await import('./family-repair/sample.ts');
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
    setFeedback('已创建行程');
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
      const restored = await store.undo(doc.id, opId(), { actorId: effectiveActorForDoc(doc) });
      currentTrip.current = restored;
      setDoc(restored); setTrips(await store.list()); setLastOp(null); setFeedback('已撤销'); setProposal(null);
      scheduleSyncPush(restored);
    } catch (e) { setError(errText(e)); }
  };

  const selectMobilePane = (nextPane: Pane) => {
    if (nextPane !== 'itinerary') setRightView(nextPane);
    if (mobilePane === nextPane) return;
    setMobilePane(nextPane);
    tactileSound.play('tick'); flashShift();
    window.scrollTo({ top: 0 });
  };

  const updateTurn = (patch: Partial<Turn>) => setTurns(items => items.map((item, i) => i === items.length - 1 ? { ...item, ...patch } : item));
  const selectPreview = (mode: 'pin' | 'hover' | 'leave', target?: string, item: ReviewTarget = 'proposal') => {
    if (mode === 'leave') { setHovered(null); return; }
    if (busy || !proposal) return;
    if (mode === 'pin') {
      setPinned({source:'proposal', item});
      setHovered(null);
      if (matchMedia('(max-width: 760px)').matches) selectMobilePane('itinerary');
    } else {
      setHovered({source:'proposal', item});
    }
    if (item !== 'proposal' && 'code' in item) target = findingDay(item) ?? target;
    if (target && doc?.core.days.some(day => day.id === target)) setDayId(target);
    if (mode === 'pin') requestAnimationFrame(() => {
      if (liveIsland) { document.querySelector('.island-stage')?.scrollIntoView({ block: 'nearest' }); return; }
      const element = document.querySelector('.itinerary-pane [data-diff]:not([data-diff="protected"])');
      if (element && (element.getBoundingClientRect().bottom > innerHeight - (matchMedia('(max-width: 760px)').matches ? 60 : 8) || element.getBoundingClientRect().top < 0))
        element.scrollIntoView({ block: 'center' });
    });
  };

  const runPlan = async (input: string) => {
    const question = input.trim();
    if (!doc || !currentDay || !question || busy || tempUnlocks.length || routeBusy) return;
    const controller = new AbortController();
    abortRef.current = controller;
    const started = performance.now();
    const { signal } = controller;
    const running = () => !signal.aborted && abortRef.current === controller;
    const history = turns.slice(-8).flatMap(turn => [
      { role: 'user' as const, content: turn.question },
      { role: 'assistant' as const, content: turn.clarification
        ? `${turn.reply}\n待选问题：${turn.clarification.prompt}\n选项：${turn.clarification.options.map((option, i) => `${i + 1}. ${option}`).join('；')}`
        : turn.reply },
    ]).filter(item => item.content.trim());
    setTurns(items => [...items.slice(-15), { question, reply: '', detail: '' }]);
    setRightView('assistant'); if (matchMedia('(max-width: 760px)').matches) setMobilePane('assistant'); setBusy(true); setTrace([]); setError(''); setOfferGateway(false); setFeedback(''); setProposal(null); setAlternatives([]);
    setRunStatus('正在核对第 ' + (dayIndex + 1) + ' 天的安排…');
    const request = '当前查看第 ' + (dayIndex + 1) + ' 天（' + currentDay.date + '）。' + question;
    let streamed = '';
    let usageLabel = '';
    let clarification: Turn['clarification'];
    let result: { proposal?: PlanProposal; reply: string; alternatives?: PlanProposal[]; clarification?: Turn['clarification'] };
    const showStatus = (message: string) => { if (running()) setRunStatus(message); };
    try {
      if (directModel) {
        const direct = await planInBrowser(connections, doc, request, signal, chunk => {
          if (!running() || streamed.length >= 2000) return;
          streamed = (streamed + chunk).slice(0, 2000);
          updateTurn({ reply: streamed });
        }, showStatus, {
          history,
          onClarification: item => {
            clarification = { kind: 'choices', prompt: item.question, options: item.choices, multi: item.multi };
            if (running()) updateTurn({ clarification });
          },
        });
        // Keep browser-direct run trace & usage in memory only (never persisted to localStorage, never includes API keys).
        const localRecord: BrowserTraceRecord = {
          runId: createId('local-run'), tripId: doc.id,
          startedAt: new Date(Date.now() - Math.round(performance.now() - started)).toISOString(),
          durationMs: Math.max(0, Math.round(performance.now() - started)), model: connections.model, prompt: question,
          toolCalls: direct.trace ?? [], usage: direct.usage,
          outcome: direct.proposal.changes.length ? 'proposal_ready' : direct.clarifications.length ? 'needs_input' : 'incomplete',
        };
        if (running()) setLocalTraceRuns(items => [...items.slice(-9), localRecord]);
        const rawUsage = direct.usage as { inputTokens?: number; outputTokens?: number } | undefined;
        if (rawUsage?.inputTokens !== undefined) usageLabel = `${(rawUsage.inputTokens ?? 0) + (rawUsage.outputTokens ?? 0)} tokens`;
        const firstChoice = direct.clarifications[0];
        clarification = clarification ?? (firstChoice ? { kind: 'choices', prompt: firstChoice.question, options: firstChoice.choices, multi: firstChoice.multi } : undefined);
        result = {
          proposal: firstChoice ? undefined : direct.proposal, alternatives: firstChoice ? [] : direct.alternatives.map(a => a.proposal),
          reply: clarification ? `${clarification.prompt}（可选：${clarification.options.join(' / ')}）` : direct.reply || streamed || '我整理了一份调整建议。',
          ...(clarification ? { clarification } : {}),
        };
      } else if (gatewayModel) {
        const gatewayResult = await planViaGateway(doc, csrfToken, request, signal, {
          onRun: id => { activeRunId.current = id; }, onStatus: showStatus,
          onTrace: message => setTrace(steps => [...steps, message]),
          onPreview: draft => { if (running()) setProposal(draft); },
          onText: chunk => {
            if (!running() || streamed.length >= 2000) return;
            streamed = (streamed + chunk).slice(0, 2000);
            updateTurn({ reply: streamed });
          },
          onClarification: card => {
            clarification = card;
            if (running()) updateTurn({ clarification: card });
          },
          onUsage: usage => { usageLabel = `${usage.promptTokens + usage.completionTokens} tokens`; },
        }, { history, conversationId: doc.id });
        result = { ...gatewayResult, ...(clarification ? { clarification } : {}) };
      } else {
        result = offlinePlan(doc, currentDay, question);
      }
      if (!running()) return;
      let draft = result.proposal;
      if (draft && requiresUserInput(draft)) {
        result.reply = draft.validation.findings[0]?.code === 'PROPOSAL_MISSING' && streamed ? streamed : draft.validation.findings[0]?.message || '请补充条件后再试。';
        draft = undefined;
      }
      const reply = result.reply || (draft ? '建议已生成，尚未应用。' : '没有可应用的变动。');
      if (!streamed && !gatewayModel) {
        showStatus('正在校验变更');
        for (let i = 0; i < reply.length; i += 2) {
          await new Promise(resolve => setTimeout(resolve, 44));
          if (!running()) return;
          updateTurn({ reply: reply.slice(0, i + 2) });
        }
      }
      if (currentTrip.current?.id !== doc.id || currentTrip.current.revision !== doc.revision)
        throw new Error('行程已改变，请基于当前版本重新规划。');
      if (draft && (directModel || gatewayModel)) draft = validatePreview(doc, draft);
      result.alternatives = (result.alternatives ?? []).map(alt => validatePreview(doc, alt)).filter(alt => alt.id !== draft?.id);
      const conflicts = draft?.validation.findings.filter(f => f.severity === 'FAIL').length ?? 0;
      const affected = draft ? protectedAnchorFindings(doc, draft.changes).length : 0;
      const locks = affected ? '触及 ' + affected + ' 项保护' : '已保护 ' + protectedVisits.length + ' 项未动';
      const detail = (draft ? '规则校验 · ' + locks + ' · ' + conflicts + ' 硬冲突' : '未改动行程') + (usageLabel ? ' · ' + usageLabel : '');
      updateTurn({ reply, detail: detail + ' · ' + ((performance.now() - started) / 1000).toFixed(1) + 's', ...(result.clarification ?? clarification ? { clarification: result.clarification ?? clarification } : {}) });
      setProposal(draft ?? null);
      setAlternatives(result.alternatives ?? []);
      if (draft && question === prompt.trim()) setPrompt('');
    } catch (e) {
      if (!running()) return;
      if (e instanceof NetworkError && gatewayModel) setOfferGateway(true);
      setProposal(null);
      const message = e instanceof SyntaxError ? '无法读取规划结果，请重试。' : errText(e);
      updateTurn({ reply: '这次没有生成提案。', detail: '请求失败 · 未改动行程' });
      setError(message);
    } finally {
      if (abortRef.current === controller) { setBusy(false); activeRunId.current = ''; abortRef.current = null; }
    }
  };

  const cancelPlan = () => {
    abortRef.current?.abort(); abortRef.current = null;
    const runId = activeRunId.current; activeRunId.current = '';
    if (runId && csrfToken) void fetch(`/api/plan-runs/${encodeURIComponent(runId)}`, { method: 'DELETE', headers: { 'X-CSRF-Token': csrfToken } }).catch(() => undefined);
    setBusy(false); setProposal(null); updateTurn({ reply: '已停止本次规划', detail: '未改动行程' });
  };

  // Hand Discovery / Repair online handoff to main workbench assistant after state & render have settled.
  useEffect(() => {
    const pending = pendingAgentPrompt.current;
    if (!pending || !doc || busy || routeBusy || loadState !== 'ready') return;
    pendingAgentPrompt.current = null;
    void runPlan(pending);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoffTick, doc?.id, doc?.revision, busy, routeBusy, loadState]);

  const onlineMapConfig: OnlineMapConfig | null = directMap
    ? { mode: 'direct', directKey: connections.amapKey }
    : gatewayMap ? { mode: 'gateway' } : null;

  const askAgentFromDiscovery = async (text: string, seed?: TripRequest) => {
    if (!seed || !text.trim() || busy) return;
    try {
      const created = createTripDocument(seed);
      pendingAgentPrompt.current = text.trim();
      const saved = await persist(created, null);
      setTempUnlocks([]); setFamilyPane(null); setProposal(null); setLastOp(null);
      setDayId(saved.core.days[0]?.id ?? ''); setRightView('assistant');
      if (matchMedia('(max-width: 760px)').matches) setMobilePane('assistant');
      setHandoffTick(t => t + 1);
    } catch (e) { setError(errText(e)); }
  };

  const askAgentFromRepair = (text: string) => {
    if (!doc || !text.trim() || busy || routeBusy) return;
    pendingAgentPrompt.current = text.trim();
    setTempUnlocks([]); setFamilyPane(null); setProposal(null);
    setRightView('assistant');
    if (matchMedia('(max-width: 760px)').matches) setMobilePane('assistant');
    setHandoffTick(t => t + 1);
  };

  const applyPlanProposal = async () => {
    if (!doc || !proposal || !store || busy) return;
    if (requiresUserInput(proposal)) { setProposal(null); setRunStatus('需要补充信息后才能生成可应用的建议。'); return; }
    if (proposal.validation.status === 'CONFLICT' || proposal.validation.findings.some((f) => f.severity === 'FAIL')) {
      setError('当前建议有明确冲突，不能应用。请先调整你设定的约束，再重新请求建议。'); return;
    }
    if (anchorConflicts.length) {
      setError('这份建议触碰了已保护的活动。请先决定保留原保护项，或仅本次解锁该项并重算。'); return;
    }
    if (proposal.baseRevision !== doc.revision) { setError('行程在建议生成后已改变，请重新检查或生成建议。'); return; }
    try {
      const operationId = opId();
      const saved = await store.applyProposal(doc.id, proposal, { opId: operationId, unlockOnce: tempUnlocks });
      currentTrip.current = saved; setDoc(saved); setTrips(items => items.map(item => item.id === saved.id ? saved : item)); setLastOp(operationId);
      setProposal(null); setAlternatives([]); setTempUnlocks([]);
      scheduleSyncPush(saved);
      if (view !== 'classic') tactileSound.perform(view, 'confirm', dayIndex);
      updateTurn({ status: '已应用' });
      const checked = validatePlan(saved); setFeedback(checked.status === 'FEASIBLE' ? '建议已应用' : '已应用，留有待核');
    } catch (e) { setError(errText(e)); }
  };

  const searchPlaces = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSearch || !doc || !searchText.trim()) return;
    searchController.current?.abort();
    const controller = new AbortController();
    searchController.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    setError(''); setPlaces([]); setSearching(true); setFeedback('');
    try {
      const city = doc.request.city, query = searchText.trim();
      const results: PlaceCandidate[] = directMap
        ? await searchAmap(connections.amapKey, city, query, signal)
        : (await (await gatewayRequest('places/search', csrfToken, { city, query }, signal)).json()).places;
      signal.throwIfAborted();
      setPlaces(results);
      if (!results.length) setError('没有找到地点，请换个名称。');
    } catch (e) {
      if (controller.signal.aborted) return;
      setOfferGateway(e instanceof NetworkError && gatewayMap);
      setError(signal.aborted ? '地点搜索超时，请稍后重试。' : errText(e));
    } finally { if (searchController.current === controller) setSearching(false); }
  };

  const addPlace = (place: PlaceCandidate) => {
    if (!currentDay) return;
    const details = { kind: 'addVisit' as const, dayId: currentDay.id, place, title: place.name, timing: null, minimumStayMinutes: null, costMinor: null };
    void edit([details]); setPlaces([]); setSearchText(''); setManualPlace('');
  };

  const chooseAnchor = (place: PlaceCandidate, end = false) => {
    if (!doc || !currentDay) return;
    const existing = doc.dayDetails[currentDay.id];
    const change: PlanChange = { kind: 'setAnchor', dayId: currentDay.id,
      anchor: end ? existing?.anchor ?? null : place,
      endAnchor: end ? place : existing?.endAnchor ?? null };
    void edit([change]);
    setPlaces([]); setSearchText('');
  };

  const estimateDayRoutes = async () => {
    if (!doc || !currentDay || routeBusy || busy || !canSearch) return;
    const details = doc.dayDetails[currentDay.id];
    if (!details?.anchor || !details.endAnchor) { setError('请先搜索并设置当日出发地点与返回地点。'); return; }
    const toCandidate = (placeId: string): PlaceCandidate | null => {
      if (doc.placeDetails[placeId]) return doc.placeDetails[placeId];
      const place = doc.core.places.find((p) => p.id === placeId);
      if (!place) return null;
      const coordinate = place.coordinate?.crs === 'GCJ-02' ? { ...place.coordinate, crs: 'GCJ-02' as const } : null;
      return { id: place.id, name: place.name, coordinate, address: null, adcode: null, provenance: 'USER', retrievedAt: null,
        expiresAt: null, applicableDate: currentDay.date, estimated: coordinate === null };
    };
    const stops = [details.anchor, ...currentDay.visitIds.map((visitId) => {
      const visit = doc.core.visits.find((v) => v.id === visitId);
      return visit ? toCandidate(visit.placeId) : null;
    }), details.endAnchor];
    if (stops.some((stop) => !stop || !stop.coordinate)) { setError('这一天有地点尚无可用坐标，请先从搜索结果中设置出发、返回和行程地点。'); return; }
    const controller = new AbortController();
    routeController.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    setRouteBusy(true); setError(''); setFeedback('正在按需查询当日路线…');
    try {
      const now = Date.now();
      const legs = await Promise.all(stops.slice(1).map(async (to, index) => {
        const from = stops[index]!;
        const departureTime = index === 0 ? doc.request.dailyStart : dayVisits[index - 1]?.visit.timing?.depart ? clockLabel(dayVisits[index - 1]!.visit.timing!.depart) : undefined;
        // Fill gaps after an edit. An explicit refresh of a complete day still fetches fresh evidence.
        const cached = missingLegs > 0 && reusableTransit(routeLegAt(details, index), from.id, to!.id, currentDay.date, departureTime, now);
        if (cached) return cached;
        if (directMap) return estimateRoute(connections.amapKey, from, to!, 'transit', currentDay.date, departureTime, doc.request.city, signal);
        const response = await gatewayRequest('routes/estimate', csrfToken, { city: doc.request.city, from, to, mode: 'transit', date: currentDay.date, departureTime, document: publicTripDocument(doc) }, signal);
        const data = await response.json() as { routes?: TripDocument['facts'] };
        const route = data.routes?.[0];
        if (!route) throw new Error(`“${from.name} → ${to!.name}”没有可用路线结果。`);
        return route;
      }));
      signal.throwIfAborted();
      const operationId = opId();
      const saved = await store!.apply(doc.id, [{ kind: 'replaceDayRoutes', dayId: currentDay.id, legs }], { expectedRevision: doc.revision, opId: operationId, actorId: effectiveActorForDoc(doc) });
      currentTrip.current = saved; setDoc(saved); setTrips(await store!.list()); setLastOp(operationId); setProposal(null); setFeedback('路线已更新');
      scheduleSyncPush(saved);
    } catch (e) {
      if (controller.signal.aborted) return;
      setOfferGateway(e instanceof NetworkError && gatewayMap);
      setError(signal.aborted ? '路线查询超时，请稍后重试。' : errText(e)); setFeedback('路线未更新');
      controller.abort();
    }
    finally { setRouteBusy(false); }
  };

  const addManualPlace = () => {
    const name = manualPlace.trim(); if (!name) return;
    addPlace({ id: createId('user'), name, coordinate: null, address: null, adcode: null, provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true });
  };

  const manualPoolCandidate = (name: string): PlaceCandidate => ({
    id: createId('user'), name, coordinate: null, address: null, adcode: null,
    provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true,
  });
  const addPlaceToPool = (place: PlaceCandidate) => {
    void edit([{ kind: 'addUnscheduledPlace', place }]);
    setPlaces([]); setSearchText(''); setManualPlace('');
  };

  const download = (filename: string, contents: string, type: string) => {
    const url = URL.createObjectURL(new Blob([contents], { type })); const anchor = document.createElement('a'); anchor.href = url; anchor.download = filename; anchor.click(); URL.revokeObjectURL(url);
  };
  const exportJson = () => doc && download(`${doc.request.city || 'morrow'}-行程备份.json`, exportBackup(doc), 'application/json');
  const [exportWithExtras, setExportWithExtras] = useState(false);
  const exportMd = () => doc && download(`${doc.request.city || 'morrow'}-行程.md`,
    exportMarkdown(doc, { includeSharedChecklist: exportWithExtras, includeUnscheduledPlaces: exportWithExtras }), 'text/markdown;charset=utf-8');
  const importJson = async (file: File) => {
    if (!store) return;
    setImportError('');
    try { const parsed: unknown = JSON.parse(await file.text()); const imported = importBackup(parsed); const saved = await persist(imported, null); setDayId(saved.core.days[0]?.id ?? ''); setFeedback('已导入副本'); }
    catch (e) { setImportError(`导入失败：${errText(e)}`); }
  };

  useEffect(() => {
    if (staticDemo || assistantOpen || !mapAvailable || !clientConfig?.amapJsKey || !doc || !mapHost.current || (mobilePane !== 'map' && !mapHost.current.offsetParent)) return;
    let alive = true;
    const start = async () => {
      if (!window.AMap) await new Promise<void>((resolve, reject) => {
        const existing = document.querySelector<HTMLScriptElement>('script[data-amap-loader]');
        const loaded = async () => {
          if (!window.AMapLoader) { reject(new Error('地图加载器未能初始化。')); return; }
          try { window.AMap = await window.AMapLoader.load({ key: clientConfig.amapJsKey!, version: '2.0' }); resolve(); }
          catch { reject(new Error('地图服务暂不可用。请检查地图配置与浏览器网络。')); }
        };
        if (existing) {
          if (window.AMapLoader) { void loaded(); return; }
          existing.addEventListener('load', () => void loaded(), { once: true }); existing.addEventListener('error', () => reject(new Error('地图服务暂不可用。')), { once: true }); return;
        }
        window._AMapSecurityConfig = { serviceHost: clientConfig.amapServiceHost };
        const script = document.createElement('script'); script.dataset.amapLoader = 'true'; script.src = 'https://webapi.amap.com/loader.js';
        script.onload = () => void loaded(); script.onerror = () => reject(new Error('地图加载失败。请检查地图配置与浏览器网络。')); document.head.append(script);
      });
      if (!alive || !mapHost.current || !window.AMap) return;
      mapRef.current?.destroy();
      const amap = window.AMap;
      if (!amap) throw new Error('地图服务暂不可用。');
      const map = new amap.Map(mapHost.current, { zoom: 12, viewMode: '2D', resizeEnable: true }); mapRef.current = map;
      const positions = currentDay?.visitIds.flatMap((visitId) => {
        const visit = doc.core.visits.find((v) => v.id === visitId);
        if (!visit) return [];
        const place = doc.core.places.find((p) => p.id === visit.placeId);
        return place?.coordinate?.crs === 'GCJ-02' ? [{ position: [place.coordinate.longitude, place.coordinate.latitude], title: place.name }] : [];
      }) ?? [];
      if (positions.length) {
        const markers = positions.map((p) => new amap.Marker({ position: p.position, title: p.title, offset: new amap.Pixel(-8, -20) })); map.add?.(markers); map.setFitView?.(markers);
      }
    };
    setMapStatus('loading');
    void start().then(() => { if (alive) setMapStatus('ready'); }).catch((e: unknown) => { if (alive) { setMapStatus('error'); setFeedback(`地图不可用：${errText(e)}`); } });
    return () => { alive = false; mapRef.current?.destroy(); mapRef.current = null; };
  }, [mapAvailable, clientConfig, doc, currentDay?.id, mobilePane, assistantOpen, view]);

  const sortedIssues = [...(validation?.findings ?? [])]
    .sort((first, second) => Number(second.severity === 'FAIL') - Number(first.severity === 'FAIL'));
  const protectedVisits = doc?.core.visits.filter((visit) => isLocked(doc.visitDetails[visit.id]?.protection)) ?? [];
  const unverifiedVisitCount = doc?.core.visits.filter((visit) => {
    const source = doc.placeDetails[visit.placeId];
    return !source || source.estimated || source.coordinate === null || !source.retrievedAt;
  }).length ?? 0;
  const anchorConflicts = doc && proposal ? protectedAnchorFindings(doc, proposal.changes).filter(f => !tempUnlocks.includes(f.entityId ?? '')) : [];
  const issueTarget = (finding: ValidationFinding): FocusTarget & { label: string } => {
    const visit = doc?.core.visits.find((v) => v.id === finding.entityId);
    if (visit) return { kind: 'visit', id: visit.id, label: visit.title || '行程地点' };
    const dayFromLeg = doc?.core.days.find((d) => d.id === finding.entityId?.split(':leg:')[0]);
    const day = doc?.core.days.find((d) => d.id === finding.entityId) ?? dayFromLeg;
    if (day) return { kind: 'route', id: day.id, label: `第 ${(doc?.core.days.indexOf(day) ?? 0) + 1} 天路线` };
    return { kind: 'trip', id: doc?.id ?? '', label: '行程整体' };
  };
  const runFocus = useCallback(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    const selector = target.kind === 'visit' ? `[data-visit-id="${escapeSelector(target.id)}"]` : target.kind === 'route' ? '#route-section' : '.trip-intro';
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) return;
    element.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
    element.classList.add('is-highlighted');
    window.setTimeout(() => element.classList.remove('is-highlighted'), 1800);
  }, []);
  useEffect(() => { if (pendingFocus.current) runFocus(); }, [dayId, doc, mobilePane, runFocus]);
  const findingDay = (finding: ValidationFinding) => doc?.core.visits.find(v => v.id === finding.entityId)?.dayId ??
    doc?.core.days.find(day => day.id === finding.entityId?.split(':leg:')[0])?.id;
  const peekFinding = (finding: ValidationFinding) => {
    if (!liveIsland || finding.severity !== 'FAIL') return;
    const day = findingDay(finding);
    if (day) setDayId(day);
    setHovered({ source:'trip', item:finding });
  };
  const focusFinding = (finding: ValidationFinding) => {
    const target = issueTarget(finding);
    setHovered(null);
    setPinned(liveIsland && finding.severity === 'FAIL' ? {source:'trip',item:finding} : null);
    setIssueOpen(false);
    pendingFocus.current = target;
    const targetDayId = target.kind === 'visit' ? doc?.core.visits.find((v) => v.id === target.id)?.dayId : target.kind === 'route' ? target.id : null;
    const targetPane: Pane = target.kind === 'route' ? 'map' : 'itinerary';
    if (targetPane === 'map') setRightView('map');
    if (mobilePane !== targetPane) setMobilePane(targetPane);
    if (targetDayId && targetDayId !== dayId) setDayId(targetDayId);
    else requestAnimationFrame(runFocus);
  };
  const dayIndex = doc && currentDay ? doc.core.days.findIndex((d) => d.id === currentDay.id) : 0;
  const dayDate = currentDay?.date ?? doc?.request.startDate ?? '';
  const legPlaceName = (placeId: string) => doc?.core.places.find((place) => place.id === placeId)?.name ??
    [currentDayDetails?.anchor, currentDayDetails?.endAnchor].find((place) => place?.id === placeId)?.name ?? '未命名地点';

  const chooseDay = (index: number) => {
    const day = doc?.core.days[index];
    if (!day || day.id === dayId) return;
    if (review?.source === 'trip') clearReview();
    if (view === 'classic') tactileSound.play('tick');
    else tactileSound.perform(view, 'select', index);
    flashShift(); setDayId(day.id);
    requestAnimationFrame(() => document.querySelector('.day-tab[aria-pressed="true"]')?.scrollIntoView({ block:'nearest', inline:'nearest' }));
  };
  const openPlace = () => {
    setFeedback('');
    if (matchMedia('(max-width: 760px)').matches) selectMobilePane('itinerary');
    requestAnimationFrame(() => document.getElementById(!canSearch ? 'manual-place' : 'place-search')?.focus());
  };
  const showSide = (pane: 'map' | 'assistant') => {
    if (matchMedia('(max-width: 760px)').matches) selectMobilePane(pane);
    else setRightView(pane);
    requestAnimationFrame(() => {
      if (pane === 'assistant') document.getElementById('plan-prompt')?.focus({ preventScroll: true });
      document.querySelector('.workbench-side')?.scrollIntoView({ block: 'nearest' });
    });
  };
  const locateStop = (id: string) => {
    setFocusedStop(id);
    const card = document.querySelector<HTMLElement>(`[data-visit-id="${escapeSelector(id)}"]`);
    if (!card) return;
    card.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    card.querySelector<HTMLElement>('.stop-focus')?.focus({ preventScroll: true });
  };
  const insertions = (index: number) => previewChanges
    .filter(change => change.insertAt !== undefined && Math.min(change.insertAt, dayVisits.length) === index)
    .map((change, i) => <li className="visit-item" key={'new-' + index + '-' + i} data-diff="new">
      <span className="visit-index"><Plus /></span>
      <div className="visit-card"><div className="diff-hint"><span>新增</span>{change.after}</div></div>
    </li>);

  if (loadState === 'loading') return <main className="load-screen" role="status"><Compass /><p>正在打开本地行程…</p></main>;
  if (loadState === 'error') return <main className="load-screen"><Compass /><h1>行程暂时无法打开</h1><p>{error}</p><Button variant="outline" onClick={() => location.reload()}>重新打开</Button></main>;

  return <div className="app-shell" id="home" data-edition={view} data-pane={mobilePane}>
    {view === 'film' && <div className="film-landscape" aria-hidden="true" style={{ '--scene-index': dayIndex % 4 } as CSSProperties} />}
    <CursorLayer />
    <header className="topbar">
      <div className="topbar-inner page-width">
        <a className="brand" href="#home" aria-label="向野首页">
          <span className="brand-mark"><BrandMark /></span>
          <span className="brand-name">向野</span>
          <span className="brand-en">Morrow</span>
        </a>
        {!doc && resumeTrip.current && <Button variant="ghost" onClick={() => setDoc(resumeTrip.current)}>返回行程</Button>}
        {doc && <div className="trip-switcher">
          <span className="crumb-label">我的行程</span>
          <Button variant="ghost" className="trip-switch-button" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
            <span>{doc.request.city || doc.core.trip.title}</span><ChevronDown data-icon="inline-end" />
          </Button>
          {menuOpen && <div className="trip-menu" role="menu" aria-label="已保存行程">
            {trips.map((trip) => <Button variant="ghost" role="menuitem" disabled={busy || routeBusy} aria-current={trip.id === doc.id ? 'page' : undefined} key={trip.id} onClick={() => { setDoc(trip); setMenuOpen(false); setLastOp(null); setProposal(null); }}>
              <span>{trip.request.city || trip.core.trip.title}</span><time className="num" dateTime={trip.request.startDate}>{trip.request.startDate}</time>
            </Button>)}
            <Button variant="ghost" role="menuitem" className="trip-menu-add" onClick={() => { setCreateTab('blank'); setMenuOpen(false); }}><Plus data-icon="inline-start" />新建行程</Button>
            {view === 'island' && cityIds.map(city => !sampleFor(city) &&
              <Button key={city} variant="ghost" role="menuitem" disabled={busy || routeBusy} onClick={() => void loadSample(city)}>
                {cities[city].city}浮岛示例
              </Button>)}
            <Button variant="ghost" role="menuitem" onClick={() => { setFamilyPane('discovery'); setMenuOpen(false); }}>还没想好去哪</Button>
            <Button variant="ghost" role="menuitem" disabled={busy} onClick={() => void openRepairExample('replay')}>回放一次冲突修正</Button>
            <Button variant="ghost" role="menuitem" disabled={busy} onClick={() => void openRepairExample()}>试试雨天改程示例</Button>
            <TripMenuSyncGroup
              status={syncStatusSummary}
              onPull={() => void pullCloudTrips()}
              onPushCurrent={() => void pushCurrentToCloud()}
              onOpenSession={() => openSessionDialog()}
              onReviewConflicts={() => { setDismissedConflictIds([]); setMenuOpen(false); setConflictNotice(''); }}
            />
          </div>}
        </div>}
        <EditionPicker {...edition} />
        <div className="top-actions">
          {doc && <>
            <Button variant="ghost" onClick={() => void undo()} disabled={!lastOp || busy || routeBusy} aria-label="撤销上一项修改" title="撤销上一项修改"><Undo2 data-icon="inline-start" /><span className="undo-label">撤销</span></Button>
            <Button variant="outline" className="desktop-ai-toggle" onClick={() => showSide('assistant')} aria-controls="trip-assistant">
              <MessageCircle />打开对话
            </Button>
          </>}
          <Button variant="ghost" className="connection-trigger" aria-label="连接设置" title={'连接设置 · ' + modeLabel} onClick={() => setSettingsOpen(true)}>
            <Unplug /><span>{modeLabel}</span>
          </Button>
          <Button variant="ghost" size="icon-sm" className={`sound-toggle${soundOn ? ' is-on' : ''}`} aria-pressed={soundOn}
            aria-label={soundOn ? '关闭声效' : '开启声效'} title={soundOn ? '关闭声效' : '开启声效'} onClick={toggleSound}>
            {soundOn ? <Volume2 /> : <VolumeX />}
          </Button>
        </div>
      </div>
    </header>

    {settingsOpen && <ConnectionDrawer onClose={() => setSettingsOpen(false)} onChange={config => switchConnections(config)} onTest={testConnections}
      onGateway={gatewayModel && !useGateway ? () => { switchConnections(connections, true); setSettingsOpen(false); } : undefined}
      useGateway={useGateway}
      gatewayHealth={!staticDemo && health ? health : null}
      sessionSection={!staticDemo && serverAvailable ? <ConnectionSessionPanel status={syncStatusSummary}
        onOpenSession={() => openSessionDialog(sessionFailureState && !sessionReady ? sessionFailureText(sessionFailureState) : '')}
        onPull={sessionReady ? () => { void pullCloudTrips(); } : undefined} /> : undefined} />}
    <Suspense fallback={<p role="status" className="page-width">正在打开家庭出游工具…</p>}>
      {familyPane === 'discovery' && <Discovery onCreate={createFromDiscovery} onClose={() => setFamilyPane(null)}
        mapConfig={onlineMapConfig} modelAvailable={directModel || gatewayModel} onAskAgent={(text, seed) => void askAgentFromDiscovery(text, seed)} />}
      {familyPane === 'repair' && doc && <Repair key={doc.id} initialDayId={dayId} document={doc} onApply={confirmRepair} onEdit={saveEdits} onClose={() => setFamilyPane(null)}
        mapConfig={onlineMapConfig} modelAvailable={directModel || gatewayModel} onAskAgent={askAgentFromRepair} />}
      {familyPane === 'replay' && doc && <ConflictReplay key={doc.id} document={doc} onConfirm={confirmRepair} onClose={() => setFamilyPane(null)} />}
    </Suspense>
    {createTab && <TripSetup initialTab={createTab} onClose={() => setCreateTab(null)} onCreate={createTrip} onImport={importTrip} />}
    <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => { const file = e.target.files?.[0]; if (file) void importJson(file); e.currentTarget.value = ''; }} />
    {!doc ? <FirstRun view={view} onReplay={() => void openRepairExample('replay')} onCreate={() => setCreateTab('blank')} onPasteTrip={() => setCreateTab('paste')} onDiscover={() => setFamilyPane('discovery')} onRepairSample={() => void openRepairExample()} onSample={loadSample} onImport={() => fileRef.current?.click()} /> : <>
      <nav className="mobile-nav" aria-label="手机视图">
        <button aria-pressed={mobilePane === 'itinerary'} onClick={() => selectMobilePane('itinerary')}><CalendarDays />行程</button>
        <button aria-pressed={mobilePane === 'map'} data-cursor="map" data-cursor-label="路线" onClick={() => selectMobilePane('map')}><MapIcon />路线</button>
        <button aria-pressed={mobilePane === 'assistant'} onClick={() => selectMobilePane('assistant')}><MessageCircle />对话</button>
      </nav>
      <div className={'trip-workspace page-width' + (liveIsland ? ' with-world' : '')}>
        <section className="trip-intro" aria-labelledby="trip-title">
          <div className="trip-intro-main">
            <h1 id="trip-title" className={doc.request.city.length > 6 ? "long-city" : undefined}>{doc.request.city ? `${doc.request.city}行程` : doc.core.trip.title}</h1>
            <div className="trip-meta">
              <span><CalendarDays /><time className="num" dateTime={doc.request.startDate}>{doc.request.startDate}</time> · <b className="num">{doc.request.dayCount}</b> 天</span>
              <span><Users /><b className="num">{doc.request.people}</b> 位同行</span>
              {doc.request.hotel && <span><MapPin />{doc.request.hotel}</span>}
            </div>
          </div>
          {view === 'rail' && <RailPrint index={dayIndex} total={doc.core.days.length} onNext={() => doc.core.days.length > 1 ? chooseDay((dayIndex + 1) % doc.core.days.length) : showSide('map')} />}
          <div className="trip-intro-status">
            <Button variant="outline" size="sm" onClick={() => setFamilyPane('repair')} disabled={busy}><Route data-icon="inline-start" />临时变化，尽量少改</Button>
            {isSynthetic && <Badge variant="outline">合成示例 · 非实时数据</Badge>}
            <Badge variant={validation?.status === 'FEASIBLE' ? 'positive' : validation?.status === 'CONFLICT' ? 'warning' : 'secondary'}>
              {validation?.status === 'FEASIBLE' ? '已检查' : validation?.status === 'CONFLICT' ? '有冲突' : '草案'}
            </Badge>
            {protectedVisits.length > 0 && <Badge variant="outline" data-testid="import-protection-summary">
              已保护 <span className="num">{protectedVisits.length}</span> 项 · <span className="num">{unverifiedVisitCount}</span> 个地点待核实
            </Badge>}
            {Boolean(validation?.findings.length) && <div className="issue-popover">
              <button type="button" className="issue-capsule" aria-expanded={issueOpen} aria-controls="issue-locator" onClick={() => setIssueOpen(!issueOpen)}>
                <span className="num">{validation?.findings.length}</span> 项待处理<ChevronDown aria-hidden="true" />
              </button>
              {issueOpen && <div id="issue-locator" className="issue-locator" role="group" aria-label="待处理事项定位">
                <p className="issue-locator-head">硬冲突在前 · 点击定位</p>
                <ol>{sortedIssues.map((finding, index) => {
                  const target = issueTarget(finding);
                  return <li key={`${finding.code}-${finding.entityId ?? 'trip'}-${index}`}>
                    <button type="button" onClick={() => focusFinding(finding)}
                      onMouseEnter={() => peekFinding(finding)} onFocus={() => peekFinding(finding)}
                      onMouseLeave={() => setHovered(null)} onBlur={() => setHovered(null)}>
                      <span className={`issue-severity${finding.severity === 'FAIL' ? ' is-fail' : ''}`}>{finding.severity === 'FAIL' ? '硬冲突' : '待核实'}</span>
                      <span className="issue-text">{finding.message}</span>
                      <span className="issue-target">{target.label}</span>
                    </button>
                  </li>;
                })}</ol>
              </div>}
            </div>}
          </div>
        </section>

        <nav className="day-nav" aria-label="选择出行日期">
          <div className="day-tabs">{doc.core.days.map((day, index) => <button className="day-tab" key={day.id} data-note={index} data-cursor="ticket" data-cursor-label={day.visitIds.length+' 个地点'} onClick={() => chooseDay(index)} aria-pressed={day.id === currentDay?.id}>
            {view !== 'classic' && <span aria-hidden="true" className="day-no">{String(index+1).padStart(2,'0')}</span>}<strong>第 <span className="num">{index + 1}</span> 天</strong><time dateTime={day.date}>{dateLabel(day.date)}</time>
          </button>)}</div>
          <Button variant="outline" className="constraints-button" aria-label="行程约束" title="行程约束" onClick={() => setShowEdit('constraints')}><Settings2 data-icon="inline-start" /><span>行程约束</span></Button>
        </nav>

        <main className={`workspace ${assistantOpen ? 'has-assistant' : ''} ${mobilePane === 'map' ? 'mobile-map' : ''} ${mobilePane === 'assistant' ? 'mobile-ai' : ''}`}>
          {(view === 'film' || view === 'island') && <EditionStage key={liveIsland ? doc.id : currentDay?.id} proposal={busy || review?.source === 'trip' ? null : proposal} sound={soundOn}
            review={review?.source === 'trip' || previewing ? review?.item : undefined} onClearReview={clearReview}
            onLandmark={name => addPlace({ id: createId('user'), name, coordinate: null, address: null, adcode: null, provenance:'USER', retrievedAt:null, expiresAt:null, applicableDate:null, estimated:true })} view={view} doc={doc} dayIndex={dayIndex} selected={activeStop} setSelected={setFocusedStop}
            onLock={(id, locked) => void setProtection(id, locked)} onDay={chooseDay} onEdit={id => { setShowEdit(id); setEditTitle(doc.core.visits.find(v => v.id === id)?.title ?? ''); }}
            onLocate={locateStop} onAdd={openPlace} onRoute={() => showSide('map')} onChat={() => showSide('assistant')} onConstraints={() => setShowEdit('constraints')} />}
          <section className={'itinerary-pane' + (previewing ? ' is-preview' : '')} aria-label="每日安排">
            <div className="pane-heading">
              <div><h2>第 <span className="num">{dayIndex + 1}</span> 天</h2><p>{dayDate ? dateLabel(dayDate) : '日期待定'} · <span className="num">{dayVisits.length}</span> 个地点</p></div>
              {previewing && <button className="preview-flag" onClick={clearReview}><span>变更预览</span><X /></button>}
              <Button variant="outline" className="add-stop-button" aria-label="添加地点" title="添加地点" onClick={openPlace} data-cursor="ticket" data-cursor-label="加入一站"><Plus data-icon="inline-start" /><span>添加地点</span></Button>
            </div>
            <dl className="day-facts">
              <div><dt><Clock3 />当日时间</dt><dd className="num">{doc.request.dailyStart}–{doc.request.dailyEnd}</dd></div>
              <div><dt><Footprints />步行上限</dt><dd>{doc.request.maxWalkMeters == null ? '未设置' : <><span className="num">{(doc.request.maxWalkMeters / 1000).toFixed(1)}</span> km</>}</dd></div>
              <div><dt><Wallet />总预算</dt><dd>{doc.request.totalBudgetMinor == null ? '待核实' : <span className="num">{money(doc.request.totalBudgetMinor)}</span>}</dd></div>
            </dl>

            {previewChanges.filter(line => !line.visitId && line.insertAt == null).map((line, i) => <p key={i} className="diff-hint" data-diff="change">{line.label}　{line.before && <del>{line.before}</del>} {line.after}</p>)}
            {(doc.request.hotel || currentDayDetails?.anchor) && <div className="anchor-row">
              <span className="anchor-icon"><MapPin /></span><span className="anchor-place"><small>每日出发</small><strong>{currentDayDetails?.anchor?.name || doc.request.hotel}</strong></span><span className="anchor-time num">{doc.request.dailyStart}</span>
            </div>}

            <ol ref={visitListRef} className={`visit-list${entering ? ' is-entering' : ''}${shifting ? ' is-shifting' : ''}`} role="list" aria-label="行程地点">
              {dayVisits.length === 0 && !previewChanges.some(c => c.insertAt != null) && <li className="itinerary-empty"><MapPin /><div><p>当天还没有安排地点</p></div></li>}
              {dayVisits.map(({ visit, place }, index) => {
                const detail = doc.visitDetails[visit.id];
                const source = doc.placeDetails[place.id];
                const locked = isLocked(detail?.protection);
                const lockReason = readProtection(detail?.protection)?.reason ?? 'manual';
                const visitFindings = (validation?.findings ?? []).filter((finding) => finding.entityId === visit.id);
                const visitState = visitFindings.some((finding) => finding.severity === 'FAIL') ? 'conflict'
                  : visitFindings.length > 0 || source?.estimated || !placeFresh(source, dayDate) ? 'unknown' : 'ok';
                const visitStateLabel = visitState === 'conflict' ? '冲突' : visitState === 'unknown' ? '待核' : '已核';
                const sourceNote = [placeSourceLabel(source), placeFreshness(source, dayDate), visitFindings[0]?.message].filter(Boolean).join(' · ');
                const addressLine = [visit.title && visit.title !== place.name ? place.name : null, source?.address ?? null].filter(Boolean).join(' · ');
                const lines = previewChanges.filter(line => line.visitId === visit.id);
                const diff = lines.length ? 'change' : locked && previewing ? 'protected' : undefined;
                return <Fragment key={visit.id}>{insertions(index)}
                <li data-note={index} data-selected={visit.id === activeStop} data-diff={diff} className={`visit-item${locked ? ' is-locked' : ''}`} data-visit-id={visit.id} style={entering ? { '--enter-index': Math.min(index, 7) } as CSSProperties : undefined}>
                  <span className="visit-index" aria-hidden="true">{index + 1}</span>
                  <div className={`visit-card${locked ? ' is-protected' : ''}${pulse?.id === visit.id ? ` just-${pulse.kind}` : ''}`}>
                    <span className="visit-anchor" aria-hidden="true" />
                    <div className="visit-topline">
                      <span className={`visit-time${visit.timing ? ' num' : ''}`}>{visit.timing ? <>{clockLabel(visit.timing.arrival)}<span className="time-end">–{clockLabel(visit.timing.depart)}</span></> : '时间待安排'}</span>
                      <div className="visit-actions">
                        <Button variant="ghost" size="icon-sm" className={`lock-toggle${locked ? ' is-locked' : ''}`} data-cursor="stamp" data-cursor-label={locked ? '解锁' : '锁定'} data-cursor-tone={locked ? 'release' : undefined} aria-label={locked ? `解除${place.name}的保护` : `保护${place.name}`} aria-pressed={locked} title={locked ? '解除保护' : '保护'} onClick={() => void setProtection(visit.id, !locked)}>{locked ? <Lock /> : <LockOpen />}</Button>
                        <Button variant="ghost" size="icon-sm" aria-label={`将${place.name}上移`} title="上移" disabled={locked || index === 0} onClick={() => void edit([{ kind: 'moveVisit', visitId: visit.id, targetDayId: currentDay!.id, atIndex: index - 1 }])}><ArrowUp /></Button>
                        <Button variant="ghost" size="icon-sm" aria-label={`将${place.name}下移`} title="下移" disabled={locked || index === dayVisits.length - 1} onClick={() => void edit([{ kind: 'moveVisit', visitId: visit.id, targetDayId: currentDay!.id, atIndex: index + 1 }])}><ArrowDown /></Button>
                        <Button variant="ghost" size="icon-sm" aria-label={`编辑${place.name}`} title="编辑" onClick={() => { setShowEdit(visit.id); setEditTitle(visit.title); }}><Edit3 /></Button>
                        <Button variant="ghost" size="icon-sm" className="danger-action" aria-label={`删除${place.name}`} title="移除" disabled={locked} onClick={() => { if (window.confirm(`从行程中移除“${place.name}”？`)) { tactileSound.play('tap'); flashShift(); void edit([{ kind: 'removeVisit', visitId: visit.id }]); } }}><Trash2 /></Button>
                      </div>
                    </div>
                    <h3>{view === 'island' || view === 'film' ? <button className="stop-focus" data-cursor="map" data-cursor-label={view === 'film' ? '取景' : '在岛上看'}
                      onClick={() => { setFocusedStop(visit.id); document.querySelector('.film-stage, .island-stage')?.scrollIntoView({ block: 'nearest' }); }}>{withCodes(visit.title || place.name)}</button> : withCodes(visit.title || place.name)}{diff === 'protected' && <span className="diff-locked"><Lock />已保护未动</span>}</h3>
                    {lines.map((line, i) => <div key={i} className="diff-hint"><span>{line.label}</span><ArrowRight />{line.after}</div>)}
                    {addressLine && <p className="visit-address">{addressLine}</p>}
                    <div className="visit-bottomline">
                      <span><Clock3 />停留 {visit.minimumStayMinutes == null ? '待定' : <><b className="num">{visit.minimumStayMinutes}</b> 分钟</>}</span>
                      <span><Wallet />{detail?.costMinor == null ? '待核实' : <b className="num">{money(detail.costMinor)}</b>}</span>
                      {detail?.mustVisit && <Badge variant="positive">必去</Badge>}
                      <button type="button" className="booking-trigger" data-cursor="ticket" data-cursor-label={detail?.booking ? '预订详情' : '填回并锁定'} disabled={busy || tempUnlocks.length > 0} onClick={() => setBookingId(visit.id)}>
                        <Ticket />{detail?.booking ? '查看预订' : '已订？填回信息'}
                      </button>
                      <button type="button" className="pool-trigger" disabled={locked || busy || routeBusy}
                        title={locked ? '已保护活动不能暂移至待排池' : '移出当日安排并保留在待排地点池（可撤销）'}
                        aria-label={locked ? `${place.name}已保护，不能暂移至待排池` : `将${place.name}暂移至待排池`}
                        onClick={() => { tactileSound.play('tap'); void edit([{ kind: 'parkVisit', visitId: visit.id }]); }}>暂移待排</button>
                      <span className={`state-chip state-${visitState}`} title={sourceNote}>{visitStateLabel}</span>
                    </div>
                    {locked && <div className="visit-stub">
                      <span className="protection-tag" data-cursor="stamp" data-cursor-label="解锁" data-cursor-tone="release"><Lock aria-hidden="true" /><b>已锁</b></span>
                      <label className="lock-reason"><span>原因</span>
                        <select aria-label={`${place.name}的保护原因`} value={lockReason} onChange={(event) => void setProtection(visit.id, true, event.target.value as ProtectionReason)}>
                          {(Object.keys(PROTECTION_REASON_LABELS) as ProtectionReason[]).map((reason) => <option key={reason} value={reason}>{PROTECTION_REASON_LABELS[reason]}</option>)}
                        </select>
                      </label>
                    </div>}
                  </div>
                </li></Fragment>;
              })}
              {insertions(dayVisits.length)}
            </ol>

            <form className="place-search" onSubmit={(e) => { if (!canSearch || document.activeElement?.id === 'manual-place') { e.preventDefault(); addManualPlace(); } else void searchPlaces(e); }}>
              <label htmlFor={!canSearch ? 'manual-place' : 'place-search'}>添加地点</label>
              {canSearch && <div className="search-box">
                <Search className="search-icon" />
                <Input id="place-search" value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="搜索真实地点" />
                <Button type="submit" size="icon" aria-label="搜索地点" title="搜索地点" disabled={searching || !searchText.trim()}>{searching ? <span className="status-spinner" /> : <ArrowRight />}</Button>
              </div>}
              {places.length > 0 && <div className="search-results" aria-label="地点搜索结果">{places.map((place) => <div className="search-result" key={place.id}>
                <div className="result-place"><MapPin /><div><strong>{place.name}</strong><small>{place.address || '地址待核'}</small></div></div>
                <div className="result-actions">
                  <Button type="button" variant="outline" size="sm" onClick={() => addPlace(place)} aria-label={`添加${place.name}到行程`}><Plus data-icon="inline-start" />加入</Button>
                  <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => addPlaceToPool(place)} aria-label={`将${place.name}放入待排池`}>放入待排池</Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => chooseAnchor(place)} aria-label={`设${place.name}为出发地点`}>设为起点</Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => chooseAnchor(place, true)} aria-label={`设${place.name}为返回地点`}>设为返回</Button>
                </div>
              </div>)}</div>}
              <div className="manual-add"><Input id="manual-place" aria-label="手动填写地点名称" value={manualPlace} onChange={(e) => setManualPlace(e.target.value)} placeholder="手动填写地点名称" /><Button type="button" variant="outline" onClick={addManualPlace} disabled={!manualPlace.trim()}><Plus data-icon="inline-start" />加入</Button></div>
              <div className="manual-pool-row">
                <Button type="button" variant="ghost" size="sm" disabled={!manualPlace.trim() || busy}
                  aria-label="将手动填写地点放入待排池"
                  onClick={() => { const name = manualPlace.trim(); if (name) addPlaceToPool(manualPoolCandidate(name)); }}>手动地点放入待排池</Button>
              </div>
            </form>

            {(doc.request.hotel || currentDayDetails?.endAnchor) && <div className="anchor-row end-anchor">
              <span className="anchor-icon"><Flag /></span><span className="anchor-place"><small>当日返回</small><strong>{currentDayDetails?.endAnchor?.name || doc.request.hotel}</strong></span><span className="anchor-time">未定</span>
            </div>}

            <div className="workbench-collections" aria-label="待排池、清单与私人笔记">
              <UnscheduledPoolSection doc={doc} currentDayId={currentDay?.id} busy={busy || routeBusy}
                onSchedule={(unscheduledId, targetDayId) => void edit([{ kind: 'schedulePlace', unscheduledId, dayId: targetDayId }])}
                onRemove={unscheduledId => void edit([{ kind: 'removeUnscheduledPlace', unscheduledId }])} />
              <ChecklistsPanel doc={doc} busy={busy || routeBusy} actorId={viewerActorId}
                onToggle={(scope, item, checked) => edit([{ kind: 'upsertChecklistItem', scope, itemId: item.id, category: item.category, label: item.label, checked }])}
                onAdd={(scope, category, label) => void edit([{ kind: 'upsertChecklistItem', scope, category, label, checked: false }])}
                onDelete={(scope, itemId) => void edit([{ kind: 'deleteChecklistItem', scope, itemId }])} />
              <PrivateNotesSection doc={doc} busy={busy || routeBusy} actorId={viewerActorId}
                onSave={input => void edit([{ kind: 'upsertPrivateNote', ...(input.noteId ? { noteId: input.noteId } : {}), visitId: input.visitId, body: input.body }])}
                onDelete={noteId => void edit([{ kind: 'deletePrivateNote', noteId }])} />
            </div>
          </section>

          <aside className="workbench-side">
            <div className="side-head">
              <div className="view-switch" role="group" aria-label="工作台视图">
                <button aria-pressed={!assistantOpen} onClick={() => setRightView('map')}><Route />路线</button>
                <button aria-pressed={assistantOpen} onClick={() => setRightView('assistant')}><MessageCircle />对话{(busy || proposal) && !assistantOpen && <i />}</button>
              </div>
              <span className="side-caption">{assistantOpen ? directModel ? connections.model : gatewayModel ? '本机网关' : '本地回放' : '第 ' + (dayIndex + 1) + ' 天'} </span>
            </div>
          <section className="map-pane" aria-label="路线记录">
            {canSearch && <div className="pane-heading">
              <div><h2>路线耗时</h2><p>高德 · 公共交通</p></div>
              <Button variant="outline" disabled={busy || routeBusy} onClick={() => void estimateDayRoutes()}><Route />{routeBusy ? '查询中…' : '查询当日路线'}</Button>
            </div>}
            {mapAvailable && <><div className="map-canvas" data-cursor="map" data-cursor-label="路线" data-status={mapStatus} ref={mapHost} aria-label="高德地图实际地图区域">
              {mapAvailable && mapStatus === 'loading' && <div className="map-state" role="status"><span className="map-symbol"><span className="status-spinner" /></span><div><h3>载入底图</h3></div></div>}
              {mapAvailable && mapStatus === 'error' && <div className="map-state" role="status"><span className="map-symbol"><CircleAlert /></span><div><h3>地图未显示</h3><p>{feedback.startsWith('地图不可用：') ? feedback : '可重试'}</p></div></div>}
            </div>
            {mapAvailable && mapStatus === 'ready' && <div className="map-legend"><span><i className="legend-pin" />有坐标的地点</span><span><i className="legend-hollow" />缺少坐标</span><span className="map-source">地图来源：高德地图</span></div>}</>}

            <section className="route-section" id="route-section" data-cursor="map" data-cursor-label="路线" aria-labelledby="route-title">
              {view !== 'classic' && missingLegs === 0 && currentDayDetails?.anchor && currentDayDetails.endAnchor && currentLegs.every(leg => leg.durationMinutes !== null) && <div className="route-total" aria-label={'当日交通 ' + currentLegs.reduce((sum, leg) => sum + (leg.durationMinutes ?? 0), 0) + ' 分钟'}>
                <Count value={currentLegs.reduce((sum, leg) => sum + (leg.durationMinutes ?? 0), 0)} /> <span>分钟</span>
              </div>}
              <div className="route-summary">
                <div><h3 id="route-title">当日路线</h3><span><span className="num">{currentLegs.length}</span> 段{currentLegs.length > 0 && missingLegs > 0 && ` · 缺 ${missingLegs} 段`}</span></div>
              </div>
              {currentLegs.length === 0 && <div className="route-empty"><span className="route-empty-rule" aria-hidden="true" /><p>暂无路线</p></div>}
              {currentLegs.length > 0 && <ol className="route-leg-list" role="list" aria-label="当日交通路线详情">{currentLegs.map((fact, index) => {
                const expired = !fact.expiresAt || Date.parse(fact.expiresAt) <= Date.now();
                const dateMismatch = Boolean(fact.applicableDate && fact.applicableDate !== dayDate);
                const retrievedLabel = fact.retrievedAt ? new Intl.DateTimeFormat('zh-CN', { timeZone: doc.core.trip.timeZone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(fact.retrievedAt)) : null;
                return <li className="route-leg" data-note={index} key={`${fact.fromPlaceId}-${fact.toPlaceId}-${index}`}>
                  <div className="route-leg-title">
                    <h4>{legPlaceName(fact.fromPlaceId)} <ArrowRight /><span className="sr-only">到</span> {legPlaceName(fact.toPlaceId)}</h4>
                    <Badge variant={expired || dateMismatch ? 'warning' : 'positive'}>{dateMismatch ? '日期不匹配' : expired ? '时效未知' : '有效'}</Badge>
                  </div>
                  <div className="route-leg-metrics"><span>{fact.mode === 'walk' ? '步行' : fact.mode === 'transit' ? '公共交通' : fact.mode === 'drive' ? '驾车' : '方式未知'}</span><span>{fact.durationMinutes == null ? '耗时未知' : <><span className="num">{fact.durationMinutes}</span> 分钟</>}</span><span>{fact.distanceMeters == null ? '距离未知' : <><span className="num">{(fact.distanceMeters / 1000).toFixed(1)}</span> km</>}</span></div>
                  <div className="route-leg-metrics secondary"><span>步行 {fact.walkingMeters == null ? '未知' : <><span className="num">{fact.walkingMeters}</span> m</>}</span><span>换乘 {fact.transfers == null ? '未知' : <><span className="num">{fact.transfers}</span> 次</>}</span><span>车费 {fact.fareMinor == null ? '待核实' : <span className="num">{fact.provenance === 'AMAP' ? displayMoney(fact.fareMinor, DEFAULT_CURRENCY) : money(fact.fareMinor)}</span>}</span></div>
                  <p className="route-leg-source">{fact.provenance === 'AMAP' ? '高德' : fact.provenance === 'USER' ? '手动' : '合成'} · {fact.applicableDate ? <span className="num">{fact.applicableDate}</span> : '日期未知'} · {retrievedLabel ? <span className="num">{retrievedLabel}</span> : '时间未知'}</p>
                </li>;
              })}</ol>}
            </section>
          </section>

          {currentDay && <Conversation doc={doc} day={currentDay} turns={turns} busy={busy} routeBusy={routeBusy} status={runStatus}
            prompt={prompt} setPrompt={setPrompt} onSend={question => void runPlan(question)} onStop={cancelPlan}
            proposal={proposal} changes={changes} previewing={previewing} trace={trace} protectedNames={protectedVisits.map(v => v.title)}
            alternatives={alternatives} onSelectAlternative={alt => {
              if (!doc) return;
              const next = selectAlternativeProposal(doc, proposal, alternatives, alt);
              setTempUnlocks([]);
              setAlternatives(next.alternatives);
              setProposal(next.proposal);
            }}
            conflicts={anchorConflicts} temporary={tempUnlocks.length} onPreview={selectPreview} onUnlock={id => void unlockOnceAndRecompute(id)}
            onApply={() => void applyPlanProposal()} onDiscard={discardKeepingProtection} traceSource={traceSource} />}
          </aside>
        </main>

        <footer className="workspace-footer">
          <span className="save-indicator" role="status"><HardDrive />{feedback || '行程保存在此设备'}</span>
          <div className="export-actions">
            <label className="export-extras-label" title="在 Markdown 中包含待排地点与共享清单（不含私人笔记与私人清单）">
              <input type="checkbox" checked={exportWithExtras} onChange={event => setExportWithExtras(event.target.checked)} />含待排与共享清单
            </label>
            <Button variant="ghost" size="sm" onClick={exportMd}><Download data-icon="inline-start" />导出 Markdown</Button>
            <Button variant="ghost" size="sm" onClick={exportJson}><Download data-icon="inline-start" />备份 JSON</Button>
            <Button variant="ghost" size="sm" onClick={() => fileRef.current?.click()}><Upload data-icon="inline-start" />导入副本</Button>
          </div>
        </footer>
      </div>

      {bookingId && <BookingDialog doc={doc} visitId={bookingId} onClose={() => setBookingId(null)} onSave={async changes => {
        await saveEdits(changes);
        flashPulse(bookingId, 'lock'); if (view === 'classic') tactileSound.play('lock'); else tactileSound.perform(view, 'lock'); setBookingId(null); setFeedback('已保存预订并锁定');
      }} />}
      {showEdit && <EditDialog doc={doc} target={showEdit} title={editTitle} setTitle={setEditTitle} onClose={() => setShowEdit(null)} onSave={(changes) => { if (showEdit !== 'constraints') setFocusedStop(showEdit); void edit(changes); setShowEdit(null); }} />}
    </>}
    {sessionDialogOpen && <SessionDialog initialActorId={sessionActorId} requiresCode={sessionRequiresCode}
      busy={sessionBusy} error={sessionError} onClose={() => { if (!sessionBusy) setSessionDialogOpen(false); }}
      onSubmit={(code, actorId) => void submitSessionLogin(code, actorId)} />}
    {activeConflict && <SyncConflictDialog key={`${activeConflict.tripId}:${activeConflict.remoteRevision ?? 'none'}`}
      item={activeConflict} index={syncConflicts.indexOf(activeConflict)} total={syncConflicts.length}
      busy={conflictBusy} notice={conflictNotice}
      onAdoptRemote={() => void handleConflictAdoptRemote()}
      onSaveCopy={() => void handleConflictSaveCopy()}
      onOverwriteCloud={() => void handleConflictOverwriteCloud()}
      onExportLocal={() => void handleConflictExportLocal()}
      onClose={() => {
        if (conflictBusy) return;
        setDismissedConflictIds(items => items.includes(activeConflict.tripId) ? items : [...items, activeConflict.tripId]);
        setConflictNotice('');
      }} />}
    {error && <Alert variant="destructive" className="toast-message"><span>{error}
      {offerGateway && <Button size="sm" variant="outline" onClick={() => switchConnections(connections, true)}>改用本机网关</Button>}</span><Button variant="ghost" size="icon-sm" aria-label="关闭错误提示" onClick={() => { setError(''); setOfferGateway(false); }}><X /></Button></Alert>}
    {importError && <Alert variant="destructive" className="toast-message"><span>{importError}</span><Button variant="ghost" size="icon-sm" aria-label="关闭导入错误" onClick={() => setImportError('')}><X /></Button></Alert>}
  </div>;
}

function FirstRun({ view, onCreate, onPasteTrip, onSample, onImport, onDiscover, onRepairSample, onReplay }: {
  view: Edition; onCreate: () => void; onPasteTrip: () => void; onSample: (city: City) => void; onImport: () => void;
  onDiscover: () => void; onRepairSample: () => void; onReplay: () => void;
}) {
  const root = useRef<HTMLElement>(null);
  const [island,setIsland] = useState<City>(()=>islandCity(new URL(location.href).searchParams.get('city') ?? '') ?? 'hangzhou');
  const sample = () => onSample(view === 'island' ? island : 'hangzhou');
  useEffect(() => observeReveal(root.current), [view]);
  return <main ref={root} className="first-run page-width">
    <div className="first-run-copy">
      <p className="first-run-kicker" data-reveal="title"><span>杭州 · 12 月</span><span><span className="num">20</span> 日 · <span className="num">2</span> 人</span></p>
      <h1 data-reveal="title" style={{ '--reveal-delay': '40ms' } as CSSProperties}><span>行程常变，</span><span>已订不变</span></h1>
      <p className="first-run-lede" data-reveal="title" style={{ '--reveal-delay': '80ms' } as CSSProperties}>锁住车票与预约，其余随时微调。</p>
      <div className="first-run-actions" data-reveal="title" style={{ '--reveal-delay': '120ms' } as CSSProperties}>
        <Button size="lg" onClick={onCreate}><FilePlus2 data-icon="inline-start" />新建行程</Button>
        <Button variant="outline" size="lg" onClick={onImport}><Upload data-icon="inline-start" />导入行程备份</Button>
      </div>
      <div className="first-run-scenarios" data-reveal="entry" style={{ '--reveal-delay': '60ms' } as CSSProperties}>
        <button type="button" className="first-run-scenario" onClick={onPasteTrip}>
          <span className="scenario-icon"><Ticket aria-hidden="true" /></span>
          <span className="scenario-copy"><strong>已有行程临时有变？</strong><small>车票 · 粘贴即锁</small></span>
          <ArrowRight className="scenario-arrow" aria-hidden="true" />
        </button>
        <button type="button" className="first-run-scenario" onClick={onDiscover}>
          <span className="scenario-icon"><Compass aria-hidden="true" /></span>
          <span className="scenario-copy"><strong>还没想好去哪？</strong><small>候选 · 先比再选</small></span>
          <ArrowRight className="scenario-arrow" aria-hidden="true" />
        </button>
      </div>
      <div className="first-run-example" data-reveal="entry" style={{ '--reveal-delay': '120ms' } as CSSProperties}>
        <Button variant="link" onClick={sample} aria-describedby="sample-note">查看合成示例 <ArrowRight data-icon="inline-end" /></Button>
        <Button variant="link" onClick={onReplay}>回放一次冲突修正 <ArrowRight data-icon="inline-end" /></Button>
        <p id="sample-note">示例数据</p>
      </div>
    </div>
    <EditionCover view={view} sample={sample} city={island} setCity={setIsland}><div className="first-run-stage">
      <figure className="stage-card stage-ticket" data-cursor="ticket" data-cursor-label="试试改行程" data-reveal="art" style={{ '--reveal-delay': '80ms' } as CSSProperties}>
        <TicketStubArt />
        <figcaption><span>存根</span><span className="num">G100 · 08:15</span></figcaption>
      </figure>
      <figure className="stage-card stage-route" data-cursor="ticket" data-cursor-label="试试改行程" data-reveal="art" style={{ '--reveal-delay': '180ms' } as CSSProperties}>
        <RouteSliceArt />
        <figcaption><span>改道</span><span className="num">15:45 → 16:30</span></figcaption>
      </figure>
      <div className="stage-stamp" aria-hidden="true" data-reveal="art" style={{ '--reveal-delay': '260ms' } as CSSProperties}><StampArt /></div>
    </div></EditionCover>
  </main>;
}

function EditDialog({ doc, target, title, setTitle, onClose, onSave }: { doc: TripDocument; target: string; title: string; setTitle: (title: string) => void; onClose: () => void; onSave: (changes: PlanChange[]) => void }) {
  const visit = doc.core.visits.find((v) => v.id === target);
  const [mustVisit, setMustVisit] = useState(Boolean(doc.visitDetails[target]?.mustVisit));
  if (target === 'constraints') return <NativeDialog labelledBy="constraint-title" className="compact-dialog" onClose={onClose}><header><div><h2 id="constraint-title">行程约束</h2></div><Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭"><X /></Button></header><ConstraintsForm doc={doc} onClose={onClose} onSave={onSave} /></NativeDialog>;
  if (!visit) return null;
  const dayDate = doc.core.days.find((d) => d.id === visit.dayId)?.date ?? doc.request.startDate;
  const { currency, timeZone } = doc.core.trip;
  const toClock = (value: string | undefined) => tripClock(value, timeZone);
  const [arrival, setArrival] = useState(toClock(visit.timing?.arrival));
  const [depart, setDepart] = useState(toClock(visit.timing?.depart));
  const [stay, setStay] = useState(visit.minimumStayMinutes?.toString() ?? '');
  const details = doc.visitDetails[target];
  const source = doc.placeDetails[visit.placeId];
  const locked = isLocked(details?.protection);
  const [cost, setCost] = useState(amountText(details?.costMinor, currency));
  const [error, setError] = useState('');
  const [walk, setWalk] = useState(details?.internalWalkMeters?.toString() ?? '');
  const [openingStart, setOpeningStart] = useState(details?.openingWindow?.start ?? '');
  const [openingEnd, setOpeningEnd] = useState(details?.openingWindow?.end ?? '');
  const save = () => {
    if (locked) return;
    const costMinor = parseAmount(cost, currency);
    if (costMinor === undefined) { setError('请检查费用金额和小数位数。'); return; }
    const start = localInstant(dayDate, arrival, timeZone);
    const end = localInstant(dayDate, depart, timeZone);
    if (arrival && depart && (!start || !end)) { setError('所选时刻在行程时区内不存在。'); return; }
    const timing = start && end ? { arrival: start, depart: end } : null;
    const openingWindow = openingStart && openingEnd ? { start: openingStart, end: openingEnd } : null;
    onSave([{ kind: 'updateVisit', visitId: visit.id, title: title.trim() || visit.title, mustVisit, timing,
      minimumStayMinutes: stay ? Number(stay) : null, costMinor,
      internalWalkMeters: walk ? Number(walk) : null, openingWindow }]);
  };
  return <NativeDialog labelledBy="edit-title" className="compact-dialog" onClose={onClose}><header><div><h2 id="edit-title">编辑地点安排</h2><p>{doc.core.places.find((p) => p.id === visit.placeId)?.name}</p></div><Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭"><X /></Button></header><div className="form-grid">
      <label className="wide-field">行程中显示的名称<Input data-initial-focus value={title} disabled={locked} onChange={(e) => setTitle(e.target.value)} /></label>
      <label>到达时间<Input type="time" value={arrival} disabled={locked} onChange={(e) => setArrival(e.target.value)} /></label>
      <label>离开时间<Input type="time" value={depart} disabled={locked} onChange={(e) => setDepart(e.target.value)} /></label>
      <label>停留时长（分钟）<Input type="number" min="0" value={stay} disabled={locked} onChange={(e) => setStay(e.target.value)} placeholder="未安排" /></label>
      <label>费用（{currencyUnit(currency)}）<Input type="number" min="0" value={cost} disabled={locked} onChange={(e) => setCost(e.target.value)} placeholder="待核实" /></label>
      <label>场馆步行（米）<Input type="number" min="0" value={walk} disabled={locked} onChange={(e) => setWalk(e.target.value)} placeholder="待核实" /></label>
      <label className="check-field"><input type="checkbox" checked={mustVisit} disabled={locked} onChange={(e) => setMustVisit(e.target.checked)} />设为必去</label>
      <label>开放时间开始<Input type="time" value={openingStart} disabled={locked} onChange={(e) => setOpeningStart(e.target.value)} /></label>
      <label>开放时间结束<Input type="time" value={openingEnd} disabled={locked} onChange={(e) => setOpeningEnd(e.target.value)} /></label>
    </div>
    {error && <p role="alert">{error}</p>}
    <BookingLinks doc={doc} visitId={visit.id} />
    <div className="edit-status">
      {locked
        ? <span className="protection-tag"><Lock aria-hidden="true" /><b>已锁</b></span>
        : <span className={`state-chip state-${placeFresh(source, dayDate) && !source?.estimated ? 'ok' : 'unknown'}`}>{placeFresh(source, dayDate) && !source?.estimated ? '已核' : '待核'}</span>}
      <span className="edit-status-note">{placeSourceLabel(source)} · {placeFreshness(source, dayDate)}</span>
    </div>
    <footer><Button variant="outline" onClick={onClose}>取消</Button><Button onClick={save} disabled={locked}><Check data-icon="inline-start" />保存</Button></footer></NativeDialog>;
}

function ConstraintsForm({ doc, onClose, onSave }: { doc: TripDocument; onClose: () => void; onSave: (changes: PlanChange[]) => void }) {
  const [transfers, setTransfers] = useState(doc.request.maxTransfers?.toString() ?? '');
  const [requiredPlaces, setRequiredPlaces] = useState(doc.request.mustVisit.join('，'));
  const { currency } = doc.core.trip;
  const [budget, setBudget] = useState(amountText(doc.request.totalBudgetMinor, currency));
  const totalBudgetMinor = parseAmount(budget, currency);
  const [maxWalk, setMaxWalk] = useState(doc.request.maxWalkMeters?.toString() ?? ''); const [dailyStart, setDailyStart] = useState(doc.request.dailyStart); const [dailyEnd, setDailyEnd] = useState(doc.request.dailyEnd); const [people, setPeople] = useState(String(doc.request.people));
  return <><div className="form-grid">
      <label>最多步行（米）<Input data-initial-focus type="number" min="0" value={maxWalk} onChange={(e) => setMaxWalk(e.target.value)} /></label>
      <label>总预算（{currencyUnit(currency)}）<Input type="number" min="0" value={budget} onChange={(e) => setBudget(e.target.value)} />
        {totalBudgetMinor === undefined && <span role="alert">请检查金额和小数位数。</span>}</label>
      <label>每日最多换乘次数<Input type="number" min="0" value={transfers} onChange={(e) => setTransfers(e.target.value)} /></label>
      <label>必去地点<Input value={requiredPlaces} onChange={(e) => setRequiredPlaces(e.target.value)} placeholder="用逗号分开；清空可取消整体要求" /></label>
      <label>同行人数<Input type="number" min="1" max="100" value={people} onChange={(e) => setPeople(e.target.value)} /></label>
      <label>每日开始时间<Input type="time" value={dailyStart} onChange={(e) => setDailyStart(e.target.value)} /></label>
      <label>每日结束时间<Input type="time" value={dailyEnd} onChange={(e) => setDailyEnd(e.target.value)} /></label>
    </div><footer><Button variant="outline" onClick={onClose}>取消</Button><Button disabled={totalBudgetMinor === undefined} onClick={() => onSave([{ kind: 'setConstraints', request: { maxWalkMeters: maxWalk ? Number(maxWalk) : null, totalBudgetMinor, maxTransfers: transfers ? Number(transfers) : null, mustVisit: requiredPlaces.split(/[，,、\n]/).map(v=>v.trim()).filter(Boolean), dailyStart, dailyEnd, people: Number(people) } }])}><Check data-icon="inline-start" />保存约束</Button></footer></>;
}

import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { SetupTab } from '@/trip-setup/draft';
import type { OnlineMapConfig } from './providers/online-map';
import { Conversation } from './conversation/Conversation';
import { sessionFailureText } from './providers/session';
import { Compass, MessageCircle, Route, X } from 'lucide-react';
import { createId, DEFAULT_CURRENCY, DEFAULT_TIME_ZONE, displayMoney, isLocked, resolveActorId, tripClock, validatePlan } from '@morrow/web-core';
import type { PlaceCandidate, PlanProposal, TripDocument } from '@morrow/web-core';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { CursorLayer } from '@/ui/cursor-layer';
import { tactileSound } from '@/ui/tactile-sound';
import TripSetup from '@/trip-setup/TripSetup';
import ConnectionDrawer from './connections/ConnectionDrawer';
import { hasMap, hasModel, readConnections } from './connections/config';
import { testConnections } from './providers/browser';
import { SessionDialog } from './sync/SessionDialog';
import { SyncConflictDialog } from './sync/SyncConflictDialog';
import { ConnectionSessionPanel } from './sync/SyncStatusControls';
import { listGatewayAgentRuns, pullGatewayRunTrace } from './providers/trace';
import { normalizeBrowserRunTrace } from './conversation/trace-format';
import type { TraceSource } from './conversation/TracePanel';
import BookingDialog from './booking/BookingDialog';
import { EditionStage, useEdition, useReadingProgress } from './editions/Edition';
import { islandCity } from './island3d/cities';
import { selectAlternativeProposal } from './conversation/suggestions';
import { describeChanges } from './conversation/diff';
import { useTripWorkspace } from './hooks/useTripWorkspace';
import { useAssistantRunner } from './hooks/useAssistantRunner';
import { useLanSync } from './hooks/useLanSync';
import { usePlaceRoutes } from './hooks/usePlaceRoutes';
import { useWorkbenchNavigation } from './hooks/useWorkbenchNavigation';
import { FirstRun } from './workbench/FirstRun';
import { EditVisitDialog } from './workbench/EditVisitDialog';
import { ConstraintsDialog } from './workbench/ConstraintsDialog';
import { ItineraryPane } from './workbench/ItineraryPane';
import { TopBar } from './workbench/TopBar';
import { MobileNav } from './workbench/MobileNav';
import { useBrowserOffline, WeatherBannerContainer } from './on-trip/WeatherBanner';
import { PwaStatus } from './pwa/PwaStatus';
import { ChunkErrorBoundary, LazyViewFallback } from './components/ChunkErrorBoundary';
import { DayNav, MapRoutePane, TripIntro, WorkspaceFooter } from './workbench/WorkbenchSections';
import { staticDemo, type Pane, type ReviewFocus } from './workbench/shared';
import type { Occasion } from './family-repair/assess';

const Discovery = lazy(() => import('./family-discovery/Discovery.tsx'));
const Repair = lazy(() => import('./family-repair/Repair.tsx'));
const TodayView = lazy(() => import('./on-trip/TodayView'));
const ConflictReplay = lazy(() => import('./family-repair/ConflictReplay.tsx'));
const ShareCardDialog = lazy(() => import('./share/ShareCardDialog'));

export default function App() {
  const edition = useEdition();
  const { view } = edition;
  const [focusedStop, setFocusedStop] = useState('');
  const currentTrip = useRef<TripDocument | null>(null);
  const [error, setError] = useState('');
  const [dayId, setDayId] = useState('');
  const [rightView, setRightView] = useState<'map' | 'assistant' | null>(null);
  const [connections, setConnections] = useState(readConnections);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [bookingId, setBookingId] = useState<string | null>(null);
  const [pinned, setPinned] = useState<ReviewFocus | null>(null);
  const [hovered, setHovered] = useState<ReviewFocus | null>(null);
  const searchController = useRef<AbortController | null>(null);
  const routeController = useRef<AbortController | null>(null);
  const [mobilePane, setMobilePane] = useState<Pane>('itinerary');
  const [routeBusy, setRouteBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [createTab, setCreateTab] = useState<SetupTab | null>(null);
  const [familyPane, setFamilyPane] = useState<'discovery' | 'repair' | 'replay' | null>(null);
  const [onTripOpen, setOnTripOpen] = useState(false); const [repairPreset, setRepairPreset] = useState<{ visitId?: string; occasion?: Occasion; dayId?: string } | null>(null);
  const [showEdit, setShowEdit] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [searchText, setSearchText] = useState('');
  const [places, setPlaces] = useState<PlaceCandidate[]>([]);
  const [manualPlace, setManualPlace] = useState('');
  const [importError, setImportError] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const csrfTokenRef = useRef(''); const sessionReadyRef = useRef(false); const sessionActorIdRef = useRef('');
  const [proposal, setProposal] = useState<PlanProposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [tempUnlocks, setTempUnlocks] = useState<string[]>([]);
  const [trace, setTrace] = useState<string[]>([]);
  const boundActorRef = useRef('');
  const scheduleSyncPushRef = useRef<(doc: TripDocument) => void>(() => {});
  const gatewayModelRef = useRef(false);
  const clearReview = () => { setPinned(null); setHovered(null); };

  const workspace = useTripWorkspace({
    view, dayId, setDayId, setCreateTab, setFamilyPane, setMenuOpen, setFocusedStop, setError, setFeedback, setImportError,
    abortRef, currentTrip, sessionReadyRef, sessionActorIdRef, boundActorRef, busy, setProposal, setTrace, setTempUnlocks, scheduleSyncPushRef,
  });
  const { doc, setDoc, trips, store, resumeTrip, loadState, lastOp, setLastOp, soundOn, toggleSound, pulse, entering, shifting, flashPulse, flashShift, edit, setProtection } = workspace;
  const { createTrip, importTrip, createFromDiscovery, openRepairExample, confirmRepair, saveEdits, sampleFor, loadSample, undo, exportJson, exportWithExtras, setExportWithExtras, exportMd, exportCalendar, importJson, effectiveActorForDoc } = workspace;
  const currentDay = doc?.core.days.find((d) => d.id === dayId) ?? doc?.core.days[0];
  const money = (minor: number) => displayMoney(minor, doc?.core.trip.currency ?? DEFAULT_CURRENCY);
  const clockLabel = (value: string) => tripClock(value, doc?.core.trip.timeZone ?? DEFAULT_TIME_ZONE);
  useReadingProgress(view, doc, dayId, mobilePane);
  const currentDayDetails = currentDay && doc ? doc.dayDetails[currentDay.id] : undefined;
  const currentLegs = currentDayDetails?.legs ?? [];
  const missingLegs = (currentDay?.visitIds.length ?? 0) + 1 - currentLegs.length;
  const dayVisits = useMemo(() => currentDay ? currentDay.visitIds.map((id) => ({ visit: doc?.core.visits.find((v) => v.id === id), place: doc?.core.places.find((p) => p.id === doc.core.visits.find((v) => v.id === id)?.placeId) })).filter((v): v is { visit: NonNullable<typeof v.visit>; place: NonNullable<typeof v.place> } => Boolean(v.visit && v.place)) : [], [currentDay, doc]);
  const validation = doc ? validatePlan(doc) : null;
  const isSynthetic = Boolean(doc?.request.preferences.includes('SYNTHETIC PUBLIC SAMPLE'));
  const dayIndex = doc && currentDay ? doc.core.days.findIndex((d) => d.id === currentDay.id) : 0;
  const dayDate = currentDay?.date ?? doc?.request.startDate ?? '';
  const legPlaceName = (placeId: string) => doc?.core.places.find((place) => place.id === placeId)?.name ??
    [currentDayDetails?.anchor, currentDayDetails?.endAnchor].find((place) => place?.id === placeId)?.name ?? '未命名地点';

  const assistant = useAssistantRunner({
    doc, currentDay, dayIndex, loadState, store, persist: workspace.persist, currentTrip, connections, routeBusy, view,
    clearReview, abortRef, searchController, routeController, csrfTokenRef, gatewayModelRef, scheduleSyncPushRef, busy, setBusy, proposal, setProposal, tempUnlocks, setTempUnlocks, trace, setTrace,
    setDoc, setTrips: workspace.setTrips, setLastOp, setDayId, setRightView, setMobilePane, setError, setFeedback,
    setBookingId, setPlaces, setSearchText, setManualPlace, setFamilyPane,
  });
  const { turns, setTurns, turnsRef, turnsDocId, alternatives, setAlternatives, useGateway, offerGateway, setOfferGateway, prompt, setPrompt, runStatus, localTraceRuns, anchorConflicts } = assistant;
  const { runPlan, cancelPlan, askAgentFromDiscovery, askAgentFromRepair, applyPlanProposal, unlockOnceAndRecompute, discardKeepingProtection } = assistant;

  const sync = useLanSync({
    store, doc, currentTrip, turns, setTurns, turnsRef, turnsDocId, busy,
    csrfTokenRef, sessionReadyRef, sessionActorIdRef, setDoc, setTrips: workspace.setTrips, setLastOp, setDayId, setProposal,
    setSettingsOpen, setMenuOpen, setFeedback,
  });
  const { health, clientConfig, csrfToken, sessionReady, sessionActorId, sessionRequiresCode, sessionDialogOpen, sessionBusy, sessionError, sessionFailureState, syncStatus, syncConflicts, conflictBusy, conflictNotice } = sync;
  const { serverAvailable, syncStatusSummary, activeConflict, openSessionDialog, submitSessionLogin, pullCloudTrips, pushCurrentToCloud } = sync;
  const { handleConflictAdoptRemote, handleConflictSaveCopy, handleConflictOverwriteCloud, handleConflictExportLocal, setSessionDialogOpen, setDismissedConflictIds, setConflictNotice } = sync;
  const gatewayMap = Boolean(sessionReady && health?.mapConfigured && health.liveEnabled && health.quotaConfirmed);
  const gatewayModel = Boolean(sessionReady && health?.ready && health.modelConfigured && health.liveEnabled && health.quotaConfirmed);
  const directMap = hasMap(connections) && !useGateway;
  const directModel = hasModel(connections) && !useGateway;
  const canSearch = directMap || gatewayMap;
  const mapAvailable = Boolean(clientConfig?.amapJsKey && gatewayMap && !directMap && !directModel);
  const browserOffline = useBrowserOffline();
  const weatherChannelOptions = useMemo(() => ({ directKey: directMap ? connections.amapKey : null, gatewayReady: gatewayMap, csrfToken, staticDemo, offline: browserOffline }), [directMap, connections.amapKey, gatewayMap, csrfToken, browserOffline]);
  const openRepairWithPreset = useCallback((req: { visitId?: string; occasion: Occasion; dayId?: string }) => { setRepairPreset({ visitId: req.visitId, occasion: req.occasion, dayId: req.dayId }); setFamilyPane('repair'); }, []);
  const modeLabel = directModel && directMap ? '已配置连接' : directModel ? '模型已配置' : directMap ? '高德已配置'
    : gatewayModel || gatewayMap ? '本机网关' : '本地演示';
  const liveIsland = view === 'island' && !!doc && islandCity(doc.request.city) !== null;
  const assistantOpen = rightView === 'assistant' || (rightView === null && !dayVisits.length && !currentLegs.length);
  const changes = useMemo(() => doc && proposal ? describeChanges(doc, proposal.changes) : [], [doc, proposal]);
  const review = hovered ?? pinned;
  const previewing = Boolean(proposal && review?.source === 'proposal' && !busy && proposal.baseRevision === doc?.revision);
  const previewChanges = previewing ? changes.filter(change => !change.dayId || change.dayId === currentDay?.id) : [];
  useLayoutEffect(() => {
    boundActorRef.current = sessionReady && !sync.defaultActor ? sessionActorId : '';
    scheduleSyncPushRef.current = sync.scheduleSyncPush;
    csrfTokenRef.current = csrfToken; sessionReadyRef.current = sessionReady; sessionActorIdRef.current = sessionActorId;
    gatewayModelRef.current = gatewayModel;
  });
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
  // An explicitly bound non-member must never see the creator's private notebook by fallback.
  const viewerActorId = doc ? (sessionReady && !sync.defaultActor && sessionActorId
    ? sessionActorId : resolveActorId(doc.core, sessionReady ? sessionActorId : undefined)) : undefined;
  useEffect(clearReview, [doc?.id, doc?.revision]);
  useEffect(() => { if (familyPane !== 'repair') setRepairPreset(null); }, [familyPane]);

  const placeRoutes = usePlaceRoutes({
    canSearch, doc, busy, currentTrip, setDoc, setTrips: workspace.setTrips, setLastOp, currentDay, dayVisits, missingLegs, clockLabel, searchText, setSearchText, places, setPlaces, manualPlace, setManualPlace,
    connections, setConnections, csrfToken, directMap, gatewayMap, edit, store, effectiveActorForDoc, scheduleSyncPush: sync.scheduleSyncPush,
    setRouteBusy, routeBusy, searchController, routeController, abortRef, setError, setFeedback, setOfferGateway, setUseGateway: assistant.setUseGateway,
    setProposal, cancelPlan,
  });
  const { searching, switchConnections, searchPlaces, addPlace, chooseAnchor, estimateDayRoutes, addManualPlace, manualPoolCandidate, addPlaceToPool } = placeRoutes;

  const nav = useWorkbenchNavigation({
    doc, dayId, setDayId, dayVisits, currentDay, view, busy, proposal, review, liveIsland, canSearch, mobilePane, setMobilePane,
    setRightView, focusedStop, setFocusedStop, setFeedback, setPinned, setHovered, setIssueOpen, clearReview, flashShift,
  });
  const { activeStop, visitListRef, chooseDay, openPlace, showSide, locateStop, issueTarget, focusFinding, peekFinding, selectMobilePane, selectPreview } = nav;
  const onlineMapConfig: OnlineMapConfig | null = directMap
    ? { mode: 'direct', directKey: connections.amapKey }
    : gatewayMap ? { mode: 'gateway' } : null;
  const sortedIssues = [...(validation?.findings ?? [])]
    .sort((first, second) => Number(second.severity === 'FAIL') - Number(first.severity === 'FAIL'));
  const protectedVisits = doc?.core.visits.filter((visit) => isLocked(doc.visitDetails[visit.id]?.protection)) ?? [];
  const unverifiedVisitCount = doc?.core.visits.filter((visit) => {
    const source = doc.placeDetails[visit.placeId];
    return !source || source.estimated || source.coordinate === null || !source.retrievedAt;
  }).length ?? 0;

  if (loadState === 'loading') return <main className="load-screen" role="status"><Compass /><p>正在打开本地行程…</p></main>;
  if (loadState === 'error') return <main className="load-screen"><Compass /><h1>行程暂时无法打开</h1><p>{error}</p><Button variant="outline" onClick={() => location.reload()}>重新打开</Button></main>;

  return <div className="app-shell" id="home" data-edition={view} data-pane={mobilePane}>
    {view === 'film' && <div className="film-landscape" aria-hidden="true" style={{ '--scene-index': dayIndex % 4 } as CSSProperties} />}
    <CursorLayer />
    <TopBar
      actions={{ isOwner: sync.isOwner, changeMember: sync.changeMember, deleteTrip: async () => {
        await workspace.deleteTrip(sync.removeRemoteTrip);
        setOnTripOpen(false); setBookingId(null); setShowEdit(null); setFocusedStop('');
      } }}
      doc={doc} resumeTrip={resumeTrip} setDoc={setDoc} trips={trips} busy={busy} routeBusy={routeBusy} menuOpen={menuOpen}
      setMenuOpen={setMenuOpen} setLastOp={setLastOp} setProposal={setProposal} setCreateTab={setCreateTab} view={view}
      sampleFor={sampleFor} loadSample={loadSample} setFamilyPane={setFamilyPane} openRepairExample={openRepairExample}
      syncStatusSummary={syncStatusSummary} pullCloudTrips={pullCloudTrips} pushCurrentToCloud={pushCurrentToCloud}
      openSessionDialog={openSessionDialog} setDismissedConflictIds={setDismissedConflictIds} setConflictNotice={setConflictNotice}
      edition={edition} undo={undo} lastOp={lastOp} modeLabel={modeLabel}
      setSettingsOpen={setSettingsOpen} soundOn={soundOn} toggleSound={toggleSound} onTripOpen={onTripOpen} onToggleOnTrip={() => setOnTripOpen(v => !v)}
      showSide={pane => { setOnTripOpen(false); showSide(pane); }}
    />
    {settingsOpen && <ConnectionDrawer onClose={() => setSettingsOpen(false)} onChange={config => switchConnections(config)} onTest={testConnections}
      onGateway={gatewayModel && !useGateway ? () => { switchConnections(connections, true); setSettingsOpen(false); } : undefined}
      useGateway={useGateway}
      gatewayHealth={!staticDemo && health ? health : null}
      sessionSection={!staticDemo && serverAvailable ? <ConnectionSessionPanel status={syncStatusSummary} onLogout={() => void sync.logout()}
        onOpenSession={() => openSessionDialog(sessionFailureState && !sessionReady ? sessionFailureText(sessionFailureState) : '')}
        onPull={sessionReady ? () => { void pullCloudTrips(); } : undefined} /> : undefined} />}
    <ChunkErrorBoundary resetKey={familyPane ?? ''} fallback={<LazyViewFallback
      title={familyPane === 'discovery' ? '在线发现模块暂未加载' : '改程工具暂未加载'}
      description="当前可能处于离线状态且该模块尚未缓存到本机。行程数据已保存在本机，可返回工作台继续离线使用。"
      actionLabel="返回工作台"
      onAction={() => { setRepairPreset(null); setFamilyPane(null); }}
    />}>
      <Suspense fallback={<p role="status" className="page-width">正在打开家庭出游工具…</p>}>
        {familyPane === 'discovery' && <Discovery onCreate={createFromDiscovery} onClose={() => setFamilyPane(null)}
          mapConfig={onlineMapConfig} modelAvailable={directModel || gatewayModel} onAskAgent={(text, seed) => { setOnTripOpen(false); void askAgentFromDiscovery(text, seed); }} />}
        {familyPane === 'repair' && doc && <Repair key={`${doc.id}:${repairPreset?.dayId ?? ''}:${repairPreset?.visitId ?? ''}:${repairPreset?.occasion ?? ''}`} initialDayId={repairPreset?.dayId ?? dayId} initialVisitId={repairPreset?.visitId} initialOccasion={repairPreset?.occasion} document={doc} onApply={confirmRepair} onEdit={saveEdits} onClose={() => { setRepairPreset(null); setFamilyPane(null); }}
          mapConfig={onlineMapConfig} modelAvailable={directModel || gatewayModel} onAskAgent={(text) => { setOnTripOpen(false); askAgentFromRepair(text); }} />}
        {familyPane === 'replay' && doc && <ConflictReplay key={doc.id} document={doc} onConfirm={confirmRepair} onClose={() => setFamilyPane(null)} />}
      </Suspense>
    </ChunkErrorBoundary>
    {createTab && <TripSetup initialTab={createTab} onClose={() => setCreateTab(null)} onCreate={createTrip} onImport={importTrip} />}
    <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => { const file = e.target.files?.[0]; if (file) void importJson(file); e.currentTarget.value = ''; }} />
    {!doc ? <FirstRun view={view} onReplay={() => void openRepairExample('replay')} onCreate={() => setCreateTab('blank')} onPasteTrip={() => setCreateTab('paste')} onDiscover={() => setFamilyPane('discovery')} onSample={loadSample} onImport={() => fileRef.current?.click()} /> : <>
      <MobileNav mobilePane={mobilePane} onTripOpen={onTripOpen} onToggleOnTrip={() => setOnTripOpen(v => !v)} onSelectPane={pane => { setOnTripOpen(false); selectMobilePane(pane); }} />
      {onTripOpen
        ? <ChunkErrorBoundary resetKey={doc.id} fallback={<LazyViewFallback title="随行视图暂未加载" actionLabel="返回工作台" onAction={() => setOnTripOpen(false)} />}>
          <Suspense fallback={<p role="status" className="page-width">正在打开随行视图…</p>}><TodayView key={doc.id} doc={doc} onSetProtection={setProtection} onOpenBooking={setBookingId} onExit={() => setOnTripOpen(false)} busy={busy || routeBusy} weatherOptions={weatherChannelOptions} onOpenRepair={openRepairWithPreset} /></Suspense>
        </ChunkErrorBoundary>
        : <div className={'trip-workspace page-width' + (liveIsland ? ' with-world' : '')}>
    <TripIntro doc={doc} dayIndex={dayIndex} view={view} chooseDay={chooseDay} showSide={showSide} setFamilyPane={setFamilyPane}
      busy={busy} isSynthetic={isSynthetic} validation={validation} protectedVisits={protectedVisits} unverifiedVisitCount={unverifiedVisitCount}
      issueOpen={issueOpen} setIssueOpen={setIssueOpen} sortedIssues={sortedIssues} issueTarget={issueTarget}
      focusFinding={focusFinding} peekFinding={peekFinding} setHovered={setHovered} />
    <DayNav doc={doc} currentDay={currentDay} view={view} chooseDay={chooseDay} setShowEdit={setShowEdit} />
        <main className={`workspace ${assistantOpen ? 'has-assistant' : ''} ${mobilePane === 'map' ? 'mobile-map' : ''} ${mobilePane === 'assistant' ? 'mobile-ai' : ''}`}>
          {(view === 'film' || view === 'island') && <EditionStage key={liveIsland ? doc.id : currentDay?.id} proposal={busy || review?.source === 'trip' ? null : proposal} sound={soundOn}
            review={review?.source === 'trip' || previewing ? review?.item : undefined} onClearReview={clearReview}
            onLandmark={name => addPlace({ id: createId('user'), name, coordinate: null, address: null, adcode: null, provenance:'USER', retrievedAt:null, expiresAt:null, applicableDate:null, estimated:true })} view={view} doc={doc} dayIndex={dayIndex} selected={activeStop} setSelected={setFocusedStop}
            onLock={(id, locked) => void setProtection(id, locked)} onDay={chooseDay} onEdit={id => { setShowEdit(id); setEditTitle(doc.core.visits.find(v => v.id === id)?.title ?? ''); }}
            onLocate={locateStop} onAdd={openPlace} onRoute={() => showSide('map')} onChat={() => showSide('assistant')} onConstraints={() => setShowEdit('constraints')} />}
    <ItineraryPane doc={doc} dayIndex={dayIndex} dayDate={dayDate} dayVisits={dayVisits} currentDay={currentDay}
      currentDayDetails={currentDayDetails} previewing={previewing} previewChanges={previewChanges} clearReview={clearReview}
      openPlace={openPlace} money={money} clockLabel={clockLabel} visitListRef={visitListRef} entering={entering} shifting={shifting}
      pulse={pulse} activeStop={activeStop} validation={validation} busy={busy} routeBusy={routeBusy} tempUnlocks={tempUnlocks}
      setBookingId={setBookingId} setShowEdit={setShowEdit} setEditTitle={setEditTitle} setProtection={setProtection} edit={edit}
      setFocusedStop={setFocusedStop} view={view} flashShift={flashShift} canSearch={canSearch} searchPlaces={searchPlaces}
      weatherBanner={currentDay ? <WeatherBannerContainer doc={doc} date={dayDate} variant="workbench" weatherOptions={weatherChannelOptions} onOpenRepair={openRepairWithPreset} busy={busy || routeBusy} showManualShortcut={browserOffline || staticDemo} /> : null}
      searchText={searchText} setSearchText={setSearchText} searching={searching} places={places} addPlace={addPlace}
      addPlaceToPool={addPlaceToPool} chooseAnchor={chooseAnchor} manualPlace={manualPlace} setManualPlace={setManualPlace}
      addManualPlace={addManualPlace} manualPoolCandidate={manualPoolCandidate} viewerActorId={viewerActorId} />
          <aside className="workbench-side">
            <div className="side-head">
              <div className="view-switch" role="group" aria-label="工作台视图">
                <button aria-pressed={!assistantOpen} onClick={() => setRightView('map')}><Route />路线</button>
                <button aria-pressed={assistantOpen} onClick={() => setRightView('assistant')}><MessageCircle />对话{(busy || proposal) && !assistantOpen && <i />}</button>
              </div>
              <span className="side-caption">{assistantOpen ? directModel ? connections.model : gatewayModel ? '本机网关' : '本地回放' : '第 ' + (dayIndex + 1) + ' 天'} </span>
            </div>
    <MapRoutePane canSearch={canSearch} busy={busy} routeBusy={routeBusy} estimateDayRoutes={estimateDayRoutes} doc={doc}
      currentDay={currentDay} currentDayDetails={currentDayDetails} currentLegs={currentLegs} missingLegs={missingLegs}
      legPlaceName={legPlaceName} dayDate={dayDate} money={money} view={view} clientConfig={clientConfig} mapAvailable={mapAvailable}
      mobilePane={mobilePane} assistantOpen={assistantOpen} feedback={feedback} setFeedback={setFeedback} />
          {currentDay && <Conversation key={doc.id} doc={doc} day={currentDay} turns={turns} busy={busy} routeBusy={routeBusy} status={runStatus}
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
    <WorkspaceFooter feedback={feedback} exportWithExtras={exportWithExtras} setExportWithExtras={setExportWithExtras}
      exportMd={exportMd} exportIcs={exportCalendar} exportJson={exportJson} openShareCard={() => setShareOpen(true)} fileRef={fileRef} />
      </div>}

      {shareOpen && <ChunkErrorBoundary resetKey={doc.id} fallback={<Alert variant="destructive" className="toast-message"><span>分享长图模块暂未加载到本机，请联网打开一次后再试。</span><Button variant="ghost" size="sm" onClick={() => setShareOpen(false)}>关闭</Button></Alert>}>
        <Suspense fallback={null}><ShareCardDialog key={doc.id} doc={doc} initialDayId={currentDay?.id} initialStyle={view === 'island' ? 'island' : 'rail'} onClose={() => setShareOpen(false)} /></Suspense>
      </ChunkErrorBoundary>}
      {bookingId && <BookingDialog doc={doc} visitId={bookingId} onClose={() => setBookingId(null)} onSave={async changes => {
        await saveEdits(changes);
        if (changes.some(c => c.kind === 'updateVisit' && c.booking === null)) { setBookingId(null); setFeedback('已清空预订信息'); return; }
        flashPulse(bookingId, 'lock'); if (view === 'classic') tactileSound.play('lock'); else tactileSound.perform(view, 'lock'); setBookingId(null); setFeedback('已保存预订并锁定');
      }} />}
      {showEdit && (showEdit === 'constraints'
        ? <ConstraintsDialog doc={doc} onClose={() => setShowEdit(null)} onSave={edit} />
        : <EditVisitDialog doc={doc} target={showEdit} title={editTitle} setTitle={setEditTitle} onClose={() => setShowEdit(null)} onSave={async changes => {
            if (!await edit(changes)) return false;
            const move = changes.find(c => c.kind === 'moveVisit');
            if (move) setDayId(move.targetDayId);
            setFocusedStop(showEdit); return true;
          }} />)}
    </>}
    {sessionDialogOpen && <SessionDialog initialActorId={sync.defaultActor ? '' : sessionActorId} requiresCode={sessionRequiresCode}
      busy={sessionBusy} error={sessionError} onClose={() => { if (!sessionBusy) setSessionDialogOpen(false); }}
      onSubmit={(code, actorId) => void submitSessionLogin(code, actorId)} />}
    {activeConflict && <SyncConflictDialog key={`${activeConflict.tripId}:${activeConflict.remoteRevision ?? 'none'}`}
      canOverwrite={!activeConflict.local?.core.trip.members.some(m => m.actorId === sessionActorId && m.role === 'viewer')}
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
    <PwaStatus />
  </div>;
}

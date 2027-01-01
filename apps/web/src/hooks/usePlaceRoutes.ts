import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react';
import { createId, publicTripDocument, reusableTransit, routeLegAt } from '@morrow/web-core';
import type { PlaceCandidate, PlanChange, TripDocument } from '@morrow/web-core';
import { searchPlaces as searchAmap, estimateRoute, NetworkError } from '../providers/amap';
import { gatewayRequest } from '../providers/gateway';
import { CONNECTIONS_KEY, readSavedConnections, type Connections } from '../connections/config';
import { errText, opId } from '../workbench/shared';

type PlaceRoutesOptions = {
  canSearch: boolean; doc: TripDocument | null; busy: boolean;
  currentTrip: { current: TripDocument | null };
  setDoc: (d: TripDocument) => void; setTrips: Dispatch<SetStateAction<TripDocument[]>>; setLastOp: (op: string | null) => void; currentDay: TripDocument['core']['days'][number] | undefined;
  dayVisits: Array<{ visit: TripDocument['core']['visits'][number]; place: TripDocument['core']['places'][number] }>;
  missingLegs: number; clockLabel: (value: string) => string;
  searchText: string; setSearchText: (s: string) => void; places: PlaceCandidate[]; setPlaces: (p: PlaceCandidate[]) => void;
  manualPlace: string; setManualPlace: (s: string) => void;
  connections: Connections; setConnections: (c: Connections) => void; csrfToken: string;
  directMap: boolean; gatewayMap: boolean; edit: (changes: PlanChange[]) => Promise<boolean>;
  store: Awaited<ReturnType<typeof import('@morrow/web-store').openTripStore>> | null;
  effectiveActorForDoc: (target: TripDocument | null | undefined) => string | undefined;
  scheduleSyncPush: (doc: TripDocument) => void;
  setRouteBusy: (v: boolean) => void; routeBusy: boolean;
  searchController: { current: AbortController | null }; routeController: { current: AbortController | null };
  abortRef: { current: AbortController | null };
  setError: (msg: string) => void; setFeedback: (msg: string) => void;
  setOfferGateway: (v: boolean) => void; setUseGateway: (v: boolean) => void;
  setProposal: (p: import('@morrow/web-core').PlanProposal | null) => void;
  cancelPlan: () => void;
};

export function usePlaceRoutes(opts: PlaceRoutesOptions) {
  const {
    canSearch, doc, busy, currentTrip, setDoc, setTrips, setLastOp, currentDay, dayVisits, missingLegs, clockLabel,
    searchText, setSearchText, places, setPlaces, manualPlace, setManualPlace,
    connections, setConnections, csrfToken, directMap, gatewayMap, edit, store,
    effectiveActorForDoc, scheduleSyncPush, setRouteBusy, routeBusy,
    searchController, routeController, abortRef, setError, setFeedback, setOfferGateway, setUseGateway, setProposal, cancelPlan,
  } = opts;

  const [searching, setSearching] = useState(false);
  // Each ref owns the corresponding busy flag. An older finally block may never release a newer request.
  const latestFeedback = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    setSearching(false);
    setPlaces([]);
    return () => { searchController.current?.abort(); searchController.current = null; };
  }, [doc?.id, currentDay?.id, searchController, setPlaces]);
  useLayoutEffect(() => {
    setRouteBusy(false);
    return () => { routeController.current?.abort(); routeController.current = null; };
  }, [doc?.id, doc?.revision, currentDay?.id, routeController, setRouteBusy]);

  const searchPlaces = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSearch || !doc || !searchText.trim()) return;
    searchController.current?.abort();
    const controller = new AbortController();
    searchController.current = latestFeedback.current = controller;
    const active = () => searchController.current === controller && !controller.signal.aborted && currentTrip.current?.id === doc.id;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    setError(''); setPlaces([]); setSearching(true); setFeedback('');
    try {
      const city = doc.request.city, query = searchText.trim();
      const results: PlaceCandidate[] = directMap
        ? await searchAmap(connections.amapKey, city, query, signal)
        : (await (await gatewayRequest('places/search', csrfToken, { city, query }, signal)).json()).places;
      signal.throwIfAborted();
      if (!active()) return;
      setPlaces(results);
      if (!results.length && latestFeedback.current === controller) setError('没有找到地点，请换个名称。');
    } catch (e) {
      if (!active() || latestFeedback.current !== controller) return;
      setOfferGateway(e instanceof NetworkError && gatewayMap);
      setError(signal.aborted ? '地点搜索超时，请稍后重试。' : errText(e));
    } finally {
      if (searchController.current === controller) { searchController.current = null; setSearching(false); }
    }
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
    routeController.current?.abort();
    const controller = new AbortController();
    routeController.current = latestFeedback.current = controller;
    const active = () => routeController.current === controller && !controller.signal.aborted &&
      currentTrip.current?.id === doc.id && currentTrip.current.revision === doc.revision;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    setRouteBusy(true); setError(''); setFeedback('');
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
      if (!active()) return;
      if (!store) throw new Error('本地行程存储尚未就绪。');
      const operationId = opId();
      const saved = await store.apply(doc.id, [{ kind: 'replaceDayRoutes', dayId: currentDay.id, legs }], { expectedRevision: doc.revision, opId: operationId, actorId: effectiveActorForDoc(doc) });
      // IndexedDB may finish after navigation. Never select the old trip or replace a newer in-memory list.
      if (!active()) return;
      currentTrip.current = saved; setDoc(saved);
      setTrips(items => items.map(item => item.id === saved.id && item.revision < saved.revision ? saved : item));
      setLastOp(operationId); setProposal(null);
      if (latestFeedback.current === controller) setFeedback('路线已更新');
      scheduleSyncPush(saved);
    } catch (e) {
      if (active() && latestFeedback.current === controller) {
        setOfferGateway(e instanceof NetworkError && gatewayMap);
        setError(signal.aborted ? '路线查询超时，请稍后重试。' : errText(e)); setFeedback('路线未更新');
      }
      controller.abort();
    } finally {
      if (routeController.current === controller) { routeController.current = null; setRouteBusy(false); }
    }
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

  const switchConnections = (config: Connections, gateway = false) => {
    if (abortRef.current) cancelPlan();
    searchController.current?.abort(); searchController.current = null; setSearching(false);
    routeController.current?.abort(); routeController.current = null; setRouteBusy(false);
    setConnections(config); setUseGateway(gateway); setOfferGateway(false);
    setPlaces([]); setError(''); setProposal(null);
  };
  const switchConnectionsRef = useRef(switchConnections);
  useLayoutEffect(() => { switchConnectionsRef.current = switchConnections; });
  useEffect(() => {
    const reload = (event: StorageEvent) => {
      if (event.key !== null && event.key !== CONNECTIONS_KEY) return;
      const saved = readSavedConnections();
      if (saved.scope !== 'session') switchConnectionsRef.current(saved.config);
    };
    window.addEventListener('storage', reload);
    return () => window.removeEventListener('storage', reload);
  }, []);

  return {
    searching, switchConnections, searchPlaces, addPlace, chooseAnchor, estimateDayRoutes,
    addManualPlace, manualPoolCandidate, addPlaceToPool,
  };
}

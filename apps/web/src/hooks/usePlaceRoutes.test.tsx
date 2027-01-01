import type { FormEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { createSampleTrip, type TripDocument } from '@morrow/web-core';
import { emptyConnections } from '../connections/config';
import { usePlaceRoutes } from './usePlaceRoutes';

const noop = () => undefined;
const event = { preventDefault: noop } as FormEvent;
afterEach(() => vi.unstubAllGlobals());

function setup() {
  const doc = createSampleTrip('杭州', 1);
  const day = doc.core.days[0]!;
  const currentTrip = { current: doc };
  const saved = { ...doc, revision: doc.revision + 1 };
  const apply = vi.fn(async () => saved);
  const callbacks = {
    setDoc: vi.fn(), setTrips: vi.fn(), setLastOp: vi.fn(), setPlaces: vi.fn(), setRouteBusy: vi.fn(),
    setError: vi.fn(), setFeedback: vi.fn(), scheduleSyncPush: vi.fn(),
  };
  const pending: Array<{ signal: AbortSignal; resolve: (r: Response) => void }> = [];
  vi.stubGlobal('fetch', (_url: string, { signal }: { signal: AbortSignal }) => new Promise<Response>(resolve => {
    // Simulate providers that still return a late response after AbortController.abort().
    pending.push({ signal, resolve });
  }));
  type Options = Parameters<typeof usePlaceRoutes>[0];
  const options: Options = {
    doc, currentDay: day, dayVisits: [], missingLegs: 0, currentTrip, clockLabel: text => text,
    store: { apply } as unknown as Options['store'], effectiveActorForDoc: () => undefined,
    busy: false, routeBusy: false, canSearch: true, searchText: '公园', setSearchText: noop, places: [], manualPlace: '', setManualPlace: noop,
    directMap: false, gatewayMap: true, connections: emptyConnections(), setConnections: noop, csrfToken: 'test', edit: async () => true,
    searchController: { current: null }, routeController: { current: null }, abortRef: { current: null },
    setUseGateway: noop, setOfferGateway: noop, setProposal: noop, cancelPlan: noop, ...callbacks,
  };
  let controls!: ReturnType<typeof usePlaceRoutes>;
  function Hook() { controls = usePlaceRoutes(options); return null; }
  renderToStaticMarkup(<Hook />);
  const resolveRoutes = () => {
    for (const route of doc.dayDetails[day.id]!.legs) pending.shift()!.resolve(Response.json({ routes: [route] }));
  };
  return { controls, callbacks, currentTrip, apply, saved, pending, resolveRoutes };
}

it('ignores an older search response and any response bound to another trip', async () => {
  const { controls, callbacks, currentTrip, pending } = setup();
  const first = controls.searchPlaces(event);
  const second = controls.searchPlaces(event);
  expect(pending[0].signal.aborted).toBe(true);
  pending[1].resolve(Response.json({ places: [{ name: '新结果' }] }));
  await second;
  pending[0].resolve(Response.json({ places: [{ name: '旧结果' }] }));
  await first;
  expect(callbacks.setPlaces).toHaveBeenLastCalledWith([{ name: '新结果' }]);
  const third = controls.searchPlaces(event);
  currentTrip.current = createSampleTrip('上海', 1);
  pending[2].resolve(Response.json({ places: [{ name: '其他行程' }] }));
  await third;
  expect(callbacks.setPlaces).toHaveBeenLastCalledWith([]);
});

it('an older route request neither saves nor releases the newer request’s busy state', async () => {
  const { controls, callbacks, apply, saved, resolveRoutes, pending } = setup();
  const first = controls.estimateDayRoutes();
  const second = controls.estimateDayRoutes();
  expect(pending[0].signal.aborted).toBe(true);
  resolveRoutes();
  await first;
  expect(apply).not.toHaveBeenCalled();
  expect(callbacks.setRouteBusy).toHaveBeenLastCalledWith(true);
  resolveRoutes();
  await second;
  expect(apply).toHaveBeenCalledTimes(1);
  expect(callbacks.setDoc).toHaveBeenCalledWith(saved);
  expect(callbacks.scheduleSyncPush).toHaveBeenCalledWith(saved);
  expect(callbacks.setRouteBusy).toHaveBeenLastCalledWith(false);
});

it('changing trips during an IndexedDB route write cannot reselect the previous trip', async () => {
  const { controls, callbacks, currentTrip, apply, saved, resolveRoutes } = setup();
  let finish!: (doc: TripDocument) => void;
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  apply.mockImplementationOnce(() => new Promise<TripDocument>(resolve => { finish = resolve; start(); }));
  const request = controls.estimateDayRoutes();
  resolveRoutes();
  await started;
  const other = createSampleTrip('上海', 1);
  currentTrip.current = other;
  finish(saved);
  await request;
  expect(currentTrip.current).toBe(other);
  expect(callbacks.setDoc).not.toHaveBeenCalled();
  expect(callbacks.setLastOp).not.toHaveBeenCalled();
  expect(callbacks.scheduleSyncPush).not.toHaveBeenCalled();
});

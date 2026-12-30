import { useCallback, useEffect, useRef } from 'react';
import type { ValidationFinding } from '@morrow/web-core';
import type { TripDocument } from '@morrow/web-core';
import { tactileSound } from '@/ui/tactile-sound';
import { observeTimeline } from '@/ui/scroll-stage';
import type { ReviewTarget } from '../conversation/diff';
import type { Edition } from '../editions/Edition';
import { escapeSelector, type FocusTarget, type Pane, type ReviewFocus } from '../workbench/shared';

type NavOptions = {
  doc: TripDocument | null; dayId: string; setDayId: (id: string) => void;
  dayVisits: unknown[]; currentDay: TripDocument['core']['days'][number] | undefined;
  view: Edition; busy: boolean; proposal: { baseRevision?: number } | null; review: { source: 'proposal' | 'trip' } | null;
  liveIsland: boolean; canSearch: boolean; mobilePane: Pane; setMobilePane: (p: Pane) => void;
  setRightView: (v: 'map' | 'assistant' | null) => void;
  focusedStop: string; setFocusedStop: (id: string) => void; setFeedback: (msg: string) => void; setPinned: (v: ReviewFocus | null) => void; setHovered: (v: ReviewFocus | null) => void;
  setIssueOpen: (v: boolean) => void; clearReview: () => void; flashShift: () => void;
};


export function useWorkbenchNavigation(opts: NavOptions) {
  const {
    doc, dayId, setDayId, dayVisits, currentDay, view, busy, proposal, review, liveIsland, canSearch,
    mobilePane, setMobilePane, setRightView, focusedStop, setFocusedStop, setFeedback, setPinned, setHovered, setIssueOpen, clearReview, flashShift,
  } = opts;

  const pendingFocus = useRef<FocusTarget | null>(null);

  const visitListRef = useRef<HTMLOListElement>(null);

  useEffect(() => setFocusedStop(''), [doc?.id, dayId]);
  const activeStop = currentDay?.visitIds.includes(focusedStop) ? focusedStop : currentDay?.visitIds[0] ?? '';

  useEffect(() => {
    if (!doc) return;
    return observeTimeline(visitListRef.current);
  }, [doc?.id, dayId, dayVisits.length]);

  const selectMobilePane = (nextPane: Pane) => {
    if (nextPane !== 'itinerary') setRightView(nextPane);
    if (mobilePane === nextPane) return;
    setMobilePane(nextPane);
    tactileSound.play('tick'); flashShift();
    window.scrollTo({ top: 0 });
  };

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

  return {
    activeStop, visitListRef, chooseDay, openPlace, showSide, locateStop, issueTarget, focusFinding, peekFinding, selectMobilePane, selectPreview,
  };
}

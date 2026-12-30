import { Fragment, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import {
  ArrowDown, ArrowRight, ArrowUp, Clock3, Edit3, Flag, Footprints, Lock, LockOpen, MapPin, Plus, Search, Ticket, Trash2, Wallet, X,
} from 'lucide-react';
import { isLocked, readProtection } from '@morrow/web-core';
import type { PlanChange, PlaceCandidate, ProtectionReason, TripDocument, ValidationResult } from '@morrow/web-core';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { tactileSound } from '@/ui/tactile-sound';
import { ChecklistsPanel, PrivateNotesSection, UnscheduledPoolSection } from '../planning/WorkbenchCollections';
import { type describeChanges } from '../conversation/diff';
import type { Edition } from '../editions/Edition';
import { dateLabel, placeFresh, placeFreshness, placeSourceLabel, PROTECTION_REASON_LABELS } from './shared';

const CODE_EXACT = /^[A-Z]{1,3}\d{1,4}$/;
const withCodes = (text: string) => text.split(/([A-Z]{1,3}\d{1,4})/g).map((part, index) => CODE_EXACT.test(part)
  ? <span key={index} className="num title-code">{part}</span>
  : part);

type ItineraryPaneProps = {
  doc: TripDocument; dayIndex: number; dayDate: string;
  dayVisits: Array<{ visit: TripDocument['core']['visits'][number]; place: TripDocument['core']['places'][number] }>;
  currentDay: TripDocument['core']['days'][number] | undefined;
  currentDayDetails: TripDocument['dayDetails'][string] | undefined;
  previewing: boolean; previewChanges: ReturnType<typeof describeChanges>;
  clearReview: () => void; openPlace: () => void; money: (minor: number) => string; clockLabel: (value: string) => string;
  visitListRef: { current: HTMLOListElement | null }; entering: boolean; shifting: boolean;
  pulse: { id: string; kind: 'lock' | 'unlock' } | null; activeStop: string; validation: ValidationResult | null;
  busy: boolean; routeBusy: boolean; tempUnlocks: string[];
  setBookingId: (id: string | null) => void; setShowEdit: (id: string | null) => void; setEditTitle: (t: string) => void;
  setProtection: (visitId: string, locked: boolean, reason?: ProtectionReason) => void;
  edit: (changes: PlanChange[]) => Promise<boolean>; setFocusedStop: (id: string) => void; view: Edition; flashShift: () => void;
  canSearch: boolean; searchPlaces: (event: FormEvent) => unknown; searchText: string; setSearchText: (s: string) => void;
  searching: boolean; places: PlaceCandidate[]; addPlace: (p: PlaceCandidate) => void; addPlaceToPool: (p: PlaceCandidate) => void;
  chooseAnchor: (p: PlaceCandidate, end?: boolean) => void; manualPlace: string; setManualPlace: (s: string) => void;
  addManualPlace: () => void; manualPoolCandidate: (name: string) => PlaceCandidate; viewerActorId: string | undefined;
  weatherBanner?: ReactNode;
};

export function ItineraryPane(props: ItineraryPaneProps) {
  const { doc, dayIndex, dayDate, dayVisits, currentDay, currentDayDetails, previewing, previewChanges, clearReview, openPlace, money, clockLabel, visitListRef, entering, shifting, pulse, activeStop, validation, busy, routeBusy, tempUnlocks, setBookingId, setShowEdit, setEditTitle, setProtection, edit, setFocusedStop, view, flashShift, canSearch, searchPlaces, searchText, setSearchText, searching, places, addPlace, addPlaceToPool, chooseAnchor, manualPlace, setManualPlace, addManualPlace, manualPoolCandidate, viewerActorId, weatherBanner } = props;

  const insertions = (index: number) => previewChanges
    .filter(change => change.insertAt !== undefined && Math.min(change.insertAt, dayVisits.length) === index)
    .map((change, i) => <li className="visit-item" key={'new-' + index + '-' + i} data-diff="new">
      <span className="visit-index"><Plus /></span>
      <div className="visit-card"><div className="diff-hint"><span>新增</span>{change.after}</div></div>
    </li>);

  return (<>
          <section className={'itinerary-pane' + (previewing ? ' is-preview' : '')} aria-label="每日安排">
            <div className="pane-heading">
              <div><h2>第 <span className="num">{dayIndex + 1}</span> 天</h2><p>{dayDate ? dateLabel(dayDate) : '日期待定'} · <span className="num">{dayVisits.length}</span> 个地点</p></div>
              {previewing && <button className="preview-flag" onClick={clearReview}><span>变更预览</span><X /></button>}
              <Button variant="outline" className="add-stop-button" aria-label="添加地点" title="添加地点" onClick={openPlace} data-cursor="ticket" data-cursor-label="加入一站"><Plus data-icon="inline-start" /><span>添加地点</span></Button>
            </div>
            {weatherBanner}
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
  </>);
}

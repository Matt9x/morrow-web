import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Aperture, ArrowDown, ArrowLeft, ArrowRight, ArrowUpRight, Blocks, CalendarDays, Compass, Focus, Layers, Lock, MapPinned, MessageCircle, Pencil, Plus, Route, SlidersHorizontal, Ticket, TrainFront, X } from 'lucide-react';
import { isLocked, tripClock, type TripDocument, type PlanProposal } from '@morrow/web-core';
import { cities, cityIds, islandCity, type City } from '../island3d/cities';
import type { ReviewTarget } from '../conversation/diff';
import { tactileSound } from '../ui/tactile-sound';
import { ChunkErrorBoundary } from '../components/ChunkErrorBoundary';

const LakeWorld = lazy(() => import('../island3d/LakeWorld'));
export const editions = ['rail','film','island','classic'] as const;
export type Edition = typeof editions[number];
const views = { rail: ['票根',Ticket], film: ['取景',Aperture], island: ['浮岛',Blocks], classic: ['原版',Layers] } as const;
const setting = 'morrow.edition.v2';
const pad = (n: number) => String(n).padStart(2, '0');
function readEdition(): Edition {
  const url = new URL(location.href);
  const requested = url.searchParams.get('view');
  if (editions.includes(requested as Edition)) return requested as Edition;
  if (islandCity(url.searchParams.get('city') ?? '')) return 'island';
  try {
    const saved = localStorage.getItem(setting);
    if (editions.includes(saved as Edition)) return saved as Edition;
  } catch { /* Private browsing can disable preferences. */ }
  return 'island';
}

export function useEdition() {
  const [view, setView] = useState<Edition>(readEdition);
  const change = (next: Edition) => {
    if (next === view) return;
    if (next !== 'classic') tactileSound.perform(next, 'open');
    const url = new URL(location.href);
    url.searchParams.set('view', next);
    history.replaceState(history.state, '', url);
    try { localStorage.setItem(setting, next); } catch { /* URL remains shareable. */ }
    setView(next);
    window.scrollTo({top:0, behavior:'instant'});
  };
  useEffect(() => {
    if (view === 'classic') return;
    const controller = new AbortController();
    const { signal } = controller;
    const fine = matchMedia('(pointer:fine) and (hover:hover)');
    let previous: Element | null = null;
    const pick = (target: EventTarget | null) => target instanceof Element
      ? target.closest<HTMLElement>('button:not(:disabled),a[href],summary,[data-note]') : null;
    const note = (el: HTMLElement) => {
      const index = el.dataset.note;
      return index ? Number(index) : Array.from(el.parentElement?.children ?? []).indexOf(el);
    };
    document.addEventListener('pointerover', e => {
      if (!fine.matches || e.pointerType === 'touch') return;
      const target = pick(e.target);
      if (target && target !== previous && !target.matches('.sound-toggle')) tactileSound.perform(view, 'hover', note(target));
      previous = target;
    }, {signal});
    document.addEventListener('click', e => {
      const target = pick(e.target);
      if (!target || target.matches('[data-choice], .sound-toggle, .lock-toggle, .day-tab, [data-performance]')) return;
      if (target.closest('.proposal-actions') && !target.hasAttribute('aria-pressed')) return;
      const cue = target.matches('.booking-trigger, .constraints-button, .connection-trigger, .trip-switch-button') ? 'tools'
        : target.matches('.desktop-ai-toggle, .first-run-scenario, [type="submit"]') ? 'open' : 'select';
      tactileSound.perform(view, cue, note(target));
    }, { capture: true, signal });
    return () => controller.abort();
  }, [view]);
  return { view, change };
}

export function EditionPicker({ view, change }: ReturnType<typeof useEdition>) {
  const picker = <nav className="edition-picker" aria-label="切换工作台">
    {editions.map((key, i) => {
      const [name, Icon] = views[key];
      return <button type="button" key={key} data-choice={key} aria-pressed={view === key} aria-label={name}
        data-note={i} data-cursor="ticket" data-cursor-label={name} onClick={() => change(key)}><Icon /><span>{name}</span></button>;
    })}
  </nav>;
  if (new URL(location.href).searchParams.has('view') || view !== 'island') return picker;
  return <details className="edition-menu"><summary aria-label="切换外观"><Layers /><span>浮岛</span></summary>{picker}</details>;
}

export function Count({ value, digits = 2 }: { value: number; digits?: number }) {
  const output = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, now - start) / 560);
      if (output.current) output.current.textContent = String(Math.round(value * (1 - (1 - t) ** 3))).padStart(digits, '0');
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, digits]);
  return <span ref={output} aria-hidden="true">{String(value).padStart(digits, '0')}</span>;
}

export function useReadingProgress(view: Edition, doc: TripDocument | null, day: string, pane: string) {
  useEffect(() => {
    if (view === 'classic' || !doc || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          (entry.target as HTMLElement).dataset.arrived = 'true';
          observer.unobserve(entry.target);
        }
      }
    }, { rootMargin: '0px 0px -5% 0px', threshold: .03 });
    const parts = document.querySelectorAll<HTMLElement>('.route-leg, .visit-item, .workspace-footer, .day-facts');
    for (const part of parts) observer.observe(part);
    return () => { observer.disconnect(); for (const part of parts) delete part.dataset.arrived; };
  }, [view, doc, day, pane]);
}

export function EditionCover({ view, sample, children, city, setCity }: {
  view: Edition; sample: () => void; children: ReactNode; city: City; setCity: (city: City) => void;
}) {
  if (view === 'classic') return children;
  if (view === 'island') return <div className="edition-cover lake-cover" data-city={city}>
    <ChunkErrorBoundary resetKey={city} fallback={<span className="cover-image" />}>
      <Suspense fallback={<span className="cover-image" />}><LakeWorld key={city} city={city} fallback={<span className="cover-image" />} /></Suspense>
    </ChunkErrorBoundary>
    <div className="city-picker" role="group" aria-label="预览浮岛">
      {cityIds.map(id=><button type="button" key={id} aria-pressed={city===id}
        onClick={()=>setCity(id)}>{cities[id].city}</button>)}
    </div>
    <button type="button" className="cover-board" data-cursor="ticket" data-cursor-label="打开示例" aria-label={'打开'+cities[city].city+'示例行程'} onClick={sample}>
      <MapPinned /><span>{cities[city].city}<span className="cover-water"> · {cities[city].water}</span></span><ArrowUpRight />
    </button>
  </div>;
  return <button type="button" className="edition-cover" data-cursor="ticket" data-cursor-label="打开示例" aria-label="打开杭州示例行程" onClick={sample}>
    <span className="cover-image" />
    {view === 'rail' && <><span className="cover-letters">MORROW</span><span className="cover-board"><TrainFront /> 杭州 <ArrowUpRight /></span></>}
    {view === 'film' && <><span className="frame-corners" /><Focus className="frame-focus" /><span className="cover-board"><Aperture /> 杭州 · 01 / 03 <ArrowUpRight /></span></>}
  </button>;
}

type StageProps = {
  review?: ReviewTarget; onClearReview: () => void;
  proposal: PlanProposal | null; sound: boolean; onLandmark: (name:string)=>void;
  doc: TripDocument; dayIndex: number; view: Edition; selected: string; setSelected: (id: string) => void;
  onEdit: (id: string) => void; onLocate: (id: string) => void; onAdd: () => void; onConstraints: () => void;
  onRoute: () => void; onChat: () => void; onLock: (id: string, locked: boolean) => void; onDay: (index: number) => void;
};


export function RailPrint({ index, total, onNext }: { index: number; total: number; onNext: () => void }) {
  return <button className="rail-print" data-cursor="ticket" data-cursor-label={total > 1 ? '下一天' : '当日路线'}
    aria-label={total > 1 ? '翻到下一天' : '前往当日路线'} onClick={onNext}>
    <span className="rail-scene" key={index} />
    <span className="rail-billet"><TrainFront /><span>DAY</span><b key={index}><Count value={index+1} /></b><span>/ {pad(total)}</span><ArrowRight /></span>
  </button>;
}

const spots = [[27,42],[81,20],[66,60],[37,69],[43,26],[84,49],[14,57],[48,48]];
export function EditionStage(props: StageProps) {
  const { doc, dayIndex, view, selected, setSelected, onAdd, onEdit, onLock, onRoute, onChat, onDay, onLocate, onConstraints } = props;
  const day = doc.core.days[dayIndex];
  const formatTime = (iso?: string) => tripClock(iso, doc.core.trip.timeZone) || '— : —';
  const ids = day.visitIds;
  const index = Math.max(0, ids.indexOf(selected));
  const visit = doc.core.visits.find(v => v.id === ids[index]);
  const locked = !!visit && isLocked(doc.visitDetails[visit.id]?.protection);
  const [tools, setTools] = useState(false);
  const [batch, setBatch] = useState(0);
  const page = batch * spots.length < ids.length || props.proposal ? batch : 0;
  useEffect(() => { setBatch(Math.floor(index / spots.length)); setTools(false); }, [index, day.id]);
  const pick = (i: number) => {
    const id = ids[i];
    if (!id || view === 'classic') return;
    tactileSound.perform(view, 'select', i);
    setSelected(id);
  };
  const step = (amount: number) => {
    if (ids.length > 1) pick((index + amount + ids.length) % ids.length);
    else if (doc.core.days.length > 1) onDay((dayIndex + amount + doc.core.days.length) % doc.core.days.length);
  };
  const arrows = ids.length > 1 || doc.core.days.length > 1 ? <div className="scene-arrows">
    <button aria-label={ids.length > 1 ? '上一站' : '前一天'} data-performance onClick={() => step(-1)}><ArrowLeft /></button>
    <button aria-label={ids.length > 1 ? '下一站' : '后一天'} data-performance onClick={() => step(1)}><ArrowRight /></button>
  </div> : null;

  if (view === 'film') return <section className="film-stage" aria-label="行程取景器">
    <div className="film-exposure" data-reel={(index + dayIndex) % 3} key={visit?.id ?? day.id} aria-hidden="true" />
    <div className="frame-corners" aria-hidden="true" />
    <div className="film-frame" key={'iris-' + (visit?.id ?? day.id)} aria-hidden="true" />
    <div className="frame-readout"><Aperture />{day.date.replaceAll('-', '.')}<span>{pad(visit ? index + 1 : 0)} / {pad(ids.length)}</span></div>
    <button className={'focus-trigger' + (locked ? ' fixed' : '')} data-cursor="stamp" data-cursor-label={visit ? locked ? '解除锁定' : '锁定这一站' : '加入地点'}
      data-performance aria-label={visit ? locked ? '取景器解除锁定' : '取景器锁定此站' : '在当天加入地点'}
      onClick={() => visit ? onLock(visit.id, !locked) : onAdd()}>
      {locked ? <Lock /> : visit ? <Focus /> : <Plus />}
    </button>
    <div className="film-caption" key={'caption-'+ (visit?.id ?? day.id)}>
      <span>{visit ? formatTime(visit.timing?.arrival) : day.date.slice(5).replace('-', '.')}</span>
      <button data-cursor="ticket" data-cursor-label={visit ? '编辑安排' : '加入地点'} onClick={() => visit ? onEdit(visit.id) : onAdd()}>
        {visit?.title || '加一站'} <Pencil />
      </button>
    </div>
    {arrows}
    <button className="focus-down" aria-label="前往日程" onClick={() => visit ? onLocate(visit.id) : onAdd()}><ArrowDown /></button>
  </section>;

  if (view !== 'island') return null;
  const slice = ids.slice(page * spots.length, (page + 1) * spots.length);
  const trail = spots.slice(0, slice.length).map(([x,y],i) => {
    if (!i) return 'M' + x + ',' + y;
    const [px,py] = spots[i - 1];
    return 'Q' + ((x + px) / 2) + ',' + (Math.min(y,py) - 10) + ' ' + x + ',' + y;
  }).join(' ');
  const live = islandCity(doc.request.city);
  const illustration = <div className="island-model" data-city={live}>
      <div className="island-art" />
      {slice.length > 1 && <svg className="island-trail" viewBox="0 0 100 100" aria-hidden="true" key={slice.join(':')}>
        <path d={trail} fill="none" stroke="#271969" strokeWidth="1.2" />
        <path d={trail} fill="none" stroke="#fff7ce" strokeWidth=".64" strokeDasharray="1.5 1.4" />
      </svg>}
      {ids.length === 0 && <button className="island-marker empty" onClick={onAdd}><Plus />加一站</button>}
      {slice.map((id, i) => {
        const stop = doc.core.visits.find(v => v.id === id)!;
        const ordinal = page*spots.length + i;
        return <button key={id} data-performance data-cursor="map" data-cursor-label={stop.title}
          className="island-marker" aria-pressed={visit?.id === id} aria-label={'定位第 ' + (ordinal + 1) + ' 站 ' + stop.title}
          data-note={i} style={{ left: spots[i][0]+'%', top: spots[i][1]+'%', '--order': i } as CSSProperties}
          onClick={() => { pick(ordinal); onLocate(id); }}>
          {isLocked(doc.visitDetails[id]?.protection) ? <Lock /> : pad(ordinal + 1)}
        </button>;
      })}
    </div>;
  return <section className={'island-stage' + (live ? ' is-live' : '')} aria-label="行程浮岛">
    {live ? <ChunkErrorBoundary resetKey={live} fallback={illustration}>
      <Suspense fallback={illustration}>
        <LakeWorld key={live} city={live} doc={doc} sound={props.sound} dayIndex={dayIndex} selected={selected} proposal={props.proposal}
          review={props.review} onClearReview={props.onClearReview}
          batch={page} onFocusPage={setBatch} onSelect={setSelected} onAdd={onAdd} onLandmark={props.onLandmark} fallback={illustration}/>
      </Suspense>
    </ChunkErrorBoundary> : illustration}
    {(ids.length > spots.length || page > 0) && <button type="button" className="more-pins" onClick={() => setBatch((page + 1) % Math.ceil(ids.length / spots.length))}>换一组 <ArrowRight /></button>}
    {visit && <button className="island-caption" data-cursor="ticket" data-cursor-label="编辑地点" onClick={() => onEdit(visit.id)}>
      <span>{formatTime(visit.timing?.arrival)}</span><b>{visit.title}</b><Pencil />
    </button>}
    <div className={'tool-orbit' + (tools ? ' unfolded' : '')} onKeyDown={event => { if (event.key === 'Escape') setTools(false); }}>
      {tools && <div className="orbit-items">
        {([[onAdd, Plus, '加入一站'], [onConstraints, SlidersHorizontal, '修改约束'], [onRoute, Route, '查看交通'], [onChat, MessageCircle, '问向野']] as const)
          .map(([action, Icon, label], i) => <button key={label} data-note={i+1} aria-label={label} data-cursor="ticket" data-cursor-label={label}
            style={{ '--order': i } as CSSProperties} onClick={() => { setTools(false); action(); }}><Icon /></button>)}
      </div>}
      <button className="tool-hub" data-performance data-cursor="ticket" data-cursor-label={tools ? '收起工具' : '打开工具'} aria-label="行程工具" aria-expanded={tools}
        onClick={() => { tactileSound.perform('island', 'tools'); setTools(open => !open); }}>{tools ? <X /> : <Compass />}</button>
    </div>
  </section>;
}

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { createId, isLocked, readProtection, type PlanChange, type PlanProposal, type TripDocument } from '@morrow/web-core';
import { createOnlineMapAdapter, type OnlineMapConfig } from '../providers/online-map';
import { assessRepair, at, emptyJourney, localClock as clock, place, rankReviews, resolveInitialRepairSelection, suggestLocalAlternatives, type Alternative, type Occasion, type Review } from './assess';
import { buildRepairAgentPrompt, candidateFromCore, hasUsableCoordinate, measureRepairLegs, repairAgentWalkLimit, repairNeighborContext, searchNearbyRepairCandidates } from './online';
import { sampleOptions } from './sample';
import './repair.css';
export { createFamilySample } from './sample';
export { assessRepair, rankReviews, resolveInitialRepairSelection } from './assess';
export type { Occasion } from './assess';

type Props = {
  document: TripDocument; initialDayId?: string; initialVisitId?: string; initialOccasion?: Occasion;
  onApply: (p: PlanProposal) => Promise<void>; onEdit: (changes: PlanChange[]) => Promise<void>; onClose: () => void;
  mapConfig?: OnlineMapConfig | null; modelAvailable?: boolean; onAskAgent?: (prompt: string) => void;
};
const occasions: Record<Occasion, string> = { rain: '下雨换室内', fatigue: '减少剩余步行', add: '想加一个地点' };
const n = (v: string) => v === '' ? null : Number(v);
function fresh(occasion: Occasion): Alternative {
  return { id: createId('candidate'), name: '', action: occasion === 'add' ? 'insert' : 'replace', place: null,
    arrival: '', depart: '', indoor: null, internalWalk: null, inbound: emptyJourney(), outbound: emptyJourney(), simulated: false };
}
function Measure({ label, value, onChange }: { label: string; value: number | null; onChange: (v: number | null) => void }) {
  return <label>{label}<input type="number" min="0" step="1" placeholder="未知" value={value ?? ''} onChange={e => onChange(n(e.target.value))} /></label>;
}
export default function Repair({ document: doc, initialDayId, initialVisitId, initialOccasion, onApply, onEdit, onClose, mapConfig, modelAvailable = false, onAskAgent }: Props) {
  const localClock = (value?: string) => clock(value, doc.core.trip.timeZone);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    return () => { if (el?.open) el.close(); };
  }, []);
  const visits = doc.core.days.flatMap(day => day.visitIds.map(id => doc.core.visits.find(v => v.id === id)!));
  const initialSelection = resolveInitialRepairSelection(doc, { initialDayId, initialVisitId, initialOccasion });
  const [targetId, setTarget] = useState(initialSelection.targetId);
  const [occasion, setOccasion] = useState<Occasion>(initialSelection.occasion);
  const [limit, setLimit] = useState<number | null>(600);
  const [options, setOptions] = useState<Alternative[]>([]);
  const [custom, setCustom] = useState<Alternative>(() => fresh(initialSelection.occasion));
  const editor = useRef<HTMLDetailsElement>(null);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [lockId, setLockId] = useState(visits.find(v => isLocked(doc.visitDetails[v.id]?.protection))?.id ?? visits[0]?.id ?? '');
  const [lockMode, setLockMode] = useState<'fixed'|'completed'|'none'>('fixed');
  const [buffer, setBuffer] = useState<number | null>(0);
  const [lockArrival, setLockArrival] = useState('');
  const [lockDepart, setLockDepart] = useState('');
  const [nearbyResults, setNearbyResults] = useState<Alternative[]>([]);
  const [onlineBusy, setOnlineBusy] = useState<'search' | 'legs' | null>(null);
  const [onlineNote, setOnlineNote] = useState('');
  const [onlineError, setOnlineError] = useState('');
  const onlineAbort = useRef<AbortController | null>(null);
  useEffect(() => () => onlineAbort.current?.abort(), []);
  const target = visits.find(v => v.id === targetId);
  const lock = visits.find(v => v.id === lockId);
  const presets = sampleOptions(doc, targetId, occasion);
  const suggestions = presets.length ? presets : suggestLocalAlternatives(doc, targetId, occasion);
  const protectedVisits = visits.filter(v => isLocked(doc.visitDetails[v.id]?.protection));
  useEffect(() => {
    onlineAbort.current?.abort();
    onlineAbort.current = null;
    setOnlineBusy(null);
    setOptions([]); setCustom(fresh(occasion)); setReviews([]); setError('');
    setNearbyResults([]); setOnlineNote(''); setOnlineError('');
  }, [doc.id, doc.revision, targetId, occasion]);
  useEffect(() => {
    const protection = readProtection(doc.visitDetails[lockId]?.protection);
    setLockMode(!protection?.locked ? 'none' : protection.reason === 'completed' ? 'completed' : 'fixed');
    setBuffer(doc.visitDetails[lockId]?.bufferBeforeMinutes ?? 0);
    setLockArrival(localClock(lock?.timing?.arrival)); setLockDepart(localClock(lock?.timing?.depart));
  }, [doc, lockId, lock]);
  const label = (id: string) => {
    const v = visits.find(item => item.id === id)!;
    const date = doc.core.days.find(d => d.id === v.dayId)!.date;
    return `${date.slice(5)} · ${v.title}${v.timing ? `（${localClock(v.timing.arrival)}）` : ''}`;
  };
  const invalidate = () => { setReviews([]); setError(''); };
  const update = (patch: Partial<Alternative>) => { invalidate(); setCustom({ ...custom, ...patch }); };
  const buildCustom = (): Alternative | null => {
    if (!custom.name.trim()) return null;
    const match = doc.core.places.find(p => p.name === custom.name.trim());
    const pickedPlace = custom.place && custom.place.name === custom.name.trim() ? custom.place : null;
    return { ...custom, name: custom.name.trim(),
      place: custom.action === 'remove' ? null : pickedPlace ?? (match && doc.placeDetails[match.id] ? doc.placeDetails[match.id] : place(custom.name.trim(), match?.id)) };
  };

  const neighborCtx = target ? repairNeighborContext(doc, targetId, custom.action) : null;
  const canNearby = Boolean(mapConfig && neighborCtx && (
    (neighborCtx.prev && hasUsableCoordinate(neighborCtx.prev.place)) ||
    hasUsableCoordinate(candidateFromCore(doc, neighborCtx.target.placeId))
  ));

  const runNearbySearch = async () => {
    if (!mapConfig || onlineBusy || !target) return;
    onlineAbort.current?.abort();
    const controller = new AbortController(); onlineAbort.current = controller;
    setOnlineBusy('search'); setOnlineError(''); setOnlineNote('正在按目标站/前一站坐标搜索高德周边候选…');
    try {
      const adapter = createOnlineMapAdapter(mapConfig);
      const result = await searchNearbyRepairCandidates(doc, targetId, occasion, custom.action, adapter, controller.signal);
      if (controller.signal.aborted) return;
      setNearbyResults(result.alternatives);
      setOnlineNote(result.alternatives.length
        ? `以「${result.centerName}」为中心找到 ${result.alternatives.length} 个候选，点「选为备选」后可用高德核算前后接驳。活动内步行仍留待核。`
        : `以「${result.centerName}」为中心暂未找到合适候选，可扩大范围或手动填写。`);
    } catch (error) {
      if (controller.signal.aborted) return;
      setOnlineNote('');
      setOnlineError(error instanceof Error ? error.message : '周边检索未完成。');
    } finally { if (onlineAbort.current === controller) setOnlineBusy(null); }
  };

  const chooseNearby = (item: Alternative) => {
    const action = occasion === 'add' ? 'insert' : custom.action === 'insert' ? 'insert' : 'replace';
    // Insert happens after the target stop: never inherit target's arrival clock.
    update({
      ...item, id: createId('candidate'), action,
      arrival: action === 'insert' ? '' : item.arrival,
      depart: action === 'insert' ? '' : item.depart,
      internalWalk: null, inbound: emptyJourney(), outbound: emptyJourney(),
    });
    setOnlineError('');
    setOnlineNote(`已选「${item.name}」（环境：${item.indoor === true ? '室内' : item.indoor === false ? '户外' : '待确认'}），${action === 'insert' ? '插在目标站之后：可填离开时刻并用高德核算前后接驳（抵达时刻由前段实测推算）。' : '可点击「用高德核算前后接驳」或补充时刻后加入备选。'}`);
  };

  const runMeasureLegs = async () => {
    if (!mapConfig || onlineBusy) return;
    const built = buildCustom();
    if (!built || built.action !== 'remove' && !built.name) { setOnlineError('先填写或选择一个备选地点，再核算前后接驳。'); return; }
    onlineAbort.current?.abort();
    const controller = new AbortController(); onlineAbort.current = controller;
    setOnlineBusy('legs'); setOnlineError(''); setOnlineNote('正在按实际离开时刻用高德核算前后接驳…');
    try {
      const adapter = createOnlineMapAdapter(mapConfig);
      const result = await measureRepairLegs(doc, targetId, built, adapter, controller.signal);
      if (controller.signal.aborted) return;
      // Do not clear `reviews` automatically via doc change; invalidate stale reviews for edited custom only.
      setReviews([]);
      setCustom(current => ({
        ...current,
        arrival: result.arrival || current.arrival,
        // Keep user's depart input untouched (result.depart === built.depart); notes guide adjustments.
        inbound: result.inbound,
        outbound: result.outbound,
        // internalWalk intentionally untouched (never fabricated).
      }));
      const warnText = result.notes.length ? ' ' + result.notes.join(' ') : '';
      setOnlineNote(`已按离开时刻填入前后接驳耗时与步行（场馆内步行仍保持原值或待核，由「比较改法」统一核算）。${warnText}`);
    } catch (error) {
      if (controller.signal.aborted) return;
      setOnlineNote('');
      setOnlineError(error instanceof Error ? error.message : '接驳核算未完成。');
    } finally { if (onlineAbort.current === controller) setOnlineBusy(null); }
  };

  const handoffAgent = () => {
    if (!onAskAgent) return;
    onAskAgent(buildRepairAgentPrompt(doc, targetId, occasion, repairAgentWalkLimit(occasion, limit), custom.name.trim() || undefined));
  };
  const addCustom = () => {
    const next = buildCustom();
    if (!next) { setError('先填写备选地点名称。'); return; }
    setOptions([...options.filter(o => o.id !== next.id), next]); setCustom(fresh(occasion)); invalidate();
  };
  const preview = () => {
    setError('');
    if (occasion === 'fatigue' && (!Number.isInteger(limit) || limit === null || limit < 0)) { setError('请填写剩余步行上限（非负整数）。'); return; }
    const editing = buildCustom();
    const all = [...new Map([...suggestions, ...options, ...(editing ? [editing] : [])].map(o => [o.id, o])).values()];
    if (!all.length) { setError('请先填写一个备选活动，再核算。'); return; }
    try { setReviews(rankReviews(all.map(option => assessRepair(doc, { targetId, occasion, remainingWalk: limit }, option)))); }
    catch (e) { setReviews([]); setError(String(e instanceof Error ? e.message : e)); }
  };
  const submit = async (review: Review) => {
    if (busy || !review.eligible) return;
    if (review.proposal.baseRevision !== doc.revision) { setReviews([]); setError('行程已经修改，请重新核算。'); return; }
    setBusy(true);
    try { await onApply(review.proposal); onClose(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const saveLock = async () => {
    if (!lock || busy) return;
    if (lockMode === 'fixed' && (!lockArrival || !lockDepart || lockDepart <= lockArrival || buffer === null || !Number.isInteger(buffer) || buffer < 0 || buffer > 1440)) {
      setError('固定安排需要当天有效的起止时刻和 0—1440 分钟的提前量。'); return;
    }
    setError(''); setBusy(true);
    const day = doc.core.days.find(d => d.id === lock.dayId)!;
    const change: PlanChange = { kind: 'updateVisit', visitId: lock.id,
      protection: lockMode === 'none' ? null : lockMode === 'completed' ? { locked: true, reason: 'completed' } : { locked: true, reason: 'manual' },
      bufferBeforeMinutes: lockMode === 'fixed' ? buffer ?? 0 : 0,
      ...(lockMode === 'fixed' && (lockArrival !== localClock(lock.timing?.arrival) || lockDepart !== localClock(lock.timing?.depart))
        ? { timing: { arrival: at(day.date, lockArrival, doc.core.trip.timeZone), depart: at(day.date, lockDepart, doc.core.trip.timeZone) } } : {}) };
    try { await onEdit([change]); setReviews([]); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return <dialog ref={dialog} aria-labelledby="repair-heading" className="setup-dialog family-repair" onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <header><div><h2 id="repair-heading">临时变化，尽量少改</h2><p>{doc.request.city} · 先看改前改后，再决定是否保存。</p></div><Button variant="ghost" onClick={onClose} disabled={busy}>关闭</Button></header>
    {!target ? <p>当前行程还没有活动。先回到日程添加地点，或从首页打开家庭周末示例。</p> : <>
      <section className="repair-row">
        <label>哪一项附近需要调整<select value={targetId} onChange={e => setTarget(e.target.value)}>{visits.map(v => <option key={v.id} value={v.id}>{label(v.id)}{isLocked(doc.visitDetails[v.id]?.protection) ? ' · 已保护' : ''}</option>)}</select></label>
        <label>发生了什么<select value={occasion} onChange={e => setOccasion(e.target.value as Occasion)}>{Object.entries(occasions).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        {occasion === 'fatigue' && <Measure label="从这里到当日结束最多还能走（米）" value={limit} onChange={v => { setLimit(v); invalidate(); }} />}
      </section>
      <details className="repair-fold"><summary>保护已完成或已订安排（{protectedVisits.length} 项）</summary>
        <p>{protectedVisits.map(v => v.title).join('、') || '暂未保护任何活动'}</p>
        <div className="repair-row"><label>选择要保护的活动<select value={lockId} onChange={e => setLockId(e.target.value)}>{visits.map(v => <option key={v.id} value={v.id}>{label(v.id)}</option>)}</select></label>
        <label>保护方式<select value={lockMode} onChange={e => setLockMode(e.target.value as typeof lockMode)}><option value="none">可调整</option><option value="completed">已完成</option><option value="fixed">固定时间与地点</option></select></label>
        {lockMode === 'fixed' && <><label>固定时刻<input type="time" value={lockArrival} onChange={e => setLockArrival(e.target.value)} /></label><label>结束时刻<input type="time" value={lockDepart} onChange={e => setLockDepart(e.target.value)} /></label>
        <Measure label="需提前到达（分钟）" value={buffer} onChange={setBuffer} /></>}</div>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void saveLock()}>保存保护设置</Button>
      </details>
      {presets.length > 0 && <div className="repair-source"><strong>冻结题面的公开模拟数据</strong><p>按苏州周日 13:00 计算，交通时长和步行量来自题卡。{occasion === 'add' ? '先检验远处特展，再试能守住返程的展览。' : '可比较预设方案，也可自行增加备选。'}</p></div>}
      {!presets.length && suggestions.length > 0 && <p>按现有行程提出：{suggestions.map(o => o.name).join('、')}。可先比较，再补充待核的事实。</p>}
      <details ref={editor} className="repair-fold" key={targetId + occasion} open={presets.length === 0 || undefined}>
        <summary>填写自己的备选活动{options.length ? `（已加入 ${options.length} 个）` : ''}</summary>
        {mapConfig && canNearby && <div className="repair-online-box" role="group" aria-label="高德在线改程工具">
          <div className="repair-online-actions">
            <Button type="button" size="sm" variant="outline" disabled={onlineBusy !== null} onClick={() => void runNearbySearch()}>搜附近室内/低步行备选</Button>
            <Button type="button" size="sm" variant="outline" disabled={onlineBusy !== null || !custom.name.trim()} onClick={() => void runMeasureLegs()}>用高德核算前后接驳</Button>
          </div>
          {onlineNote && <p role="status" className="repair-online-note">{onlineNote}</p>}
          {onlineError && <p role="alert" className="form-error">{onlineError}</p>}
          {nearbyResults.length > 0 && <ul className="repair-nearby-list" aria-label="高德周边检索候选">
            {nearbyResults.map(item => <li key={item.id} className="repair-nearby-item">
              <span className="repair-nearby-name">{item.name}</span>
              <span className="repair-nearby-tag">{item.indoor === true ? '室内' : item.indoor === false ? '户外' : '环境待确认'}{item.place?.distanceMeters != null ? ` · 约 ${item.place.distanceMeters} 米` : ''}</span>
              <Button type="button" size="sm" variant="ghost" disabled={onlineBusy !== null} aria-label={`选为备选 ${item.name}`} onClick={() => chooseNearby(item)}>选为备选</Button>
            </li>)}
          </ul>}
        </div>}
        {!mapConfig && <p className="repair-online-offline">配置高德/模型后可实测周边与接驳（当前离线，可继续手工填写）。</p>}
        <div className="repair-row"><label>调整方式<select value={custom.action} onChange={e => update({ action: e.target.value as Alternative['action'] })}>
          <option value="replace">替换选中活动</option><option value="insert">在选中活动之后插入</option><option value="remove">取消活动并直达下一站</option></select></label>
          <label>{custom.action === 'remove' ? '备选名称' : '备选地点名称'}<input value={custom.name} list="repair-places" placeholder={custom.action === 'remove' ? '例如：直接返站' : '输入或选择已保存地点'} onChange={e => update({ name: e.target.value })} /></label>
          <datalist id="repair-places">{doc.core.places.map(p => <option key={p.id} value={p.name}/>)}</datalist>
          {custom.action !== 'remove' && <><label>抵达新活动<input type="time" value={custom.arrival} onChange={e => update({ arrival: e.target.value })}/></label>
          <label>离开新活动<input type="time" value={custom.depart} onChange={e => update({ depart: e.target.value })}/></label>
          <label>活动环境<select value={custom.indoor === null ? '' : String(custom.indoor)} onChange={e => update({ indoor: e.target.value === '' ? null : e.target.value === 'true' })}>
            <option value="">待确认</option><option value="true">室内</option><option value="false">户外</option></select></label>
          <Measure label="活动内步行（米）" value={custom.internalWalk} onChange={v => update({ internalWalk: v })}/></>}
          <Measure label={custom.action === 'remove' ? '直达下一站（分钟）' : '前一站到此（分钟）'} value={custom.inbound.minutes} onChange={v => update({ inbound: { ...custom.inbound, minutes: v } })}/>
          <Measure label="前一段步行（米）" value={custom.inbound.walking} onChange={v => update({ inbound: { ...custom.inbound, walking: v } })}/>
          {custom.action !== 'remove' && <><Measure label="此处到下一站（分钟）" value={custom.outbound.minutes} onChange={v => update({ outbound: { ...custom.outbound, minutes: v } })}/>
          <Measure label="后一段步行（米）" value={custom.outbound.walking} onChange={v => update({ outbound: { ...custom.outbound, walking: v } })}/></>}
        </div><p>自填时长和路程会标为用户估计，留空会继续待核实。</p>
        {options.map(o => <button key={o.id} type="button" className="repair-chip" aria-label={`移除备选 ${o.name}`} onClick={() => { setOptions(options.filter(v => v.id !== o.id)); invalidate(); }}>{o.name} ×</button>)}
        <Button variant="outline" size="sm" disabled={!custom.name.trim()} onClick={addCustom}>加入备选，再填一个</Button>
      </details>
      <div className="repair-bottom-actions">
        <Button onClick={preview} disabled={busy}>比较改法</Button>
        {modelAvailable && onAskAgent && target && <Button type="button" variant="outline" disabled={busy || onlineBusy !== null} onClick={handoffAgent}>交给在线 Agent 综合重排</Button>}
      </div>
      {reviews.length > 0 && <section aria-label="改程方案" aria-live="polite" className="repair-reviews">
        <h3>查看改动</h3>
        {protectedVisits.length > 0 && <p>保留已保护的 {protectedVisits.length} 项安排：{protectedVisits.map(v => v.title).join('、')}。</p>}
        {reviews.map(review => { const { proposal, option } = review; const blocked = !review.eligible;
          const detail = [...new Set(proposal.validation.findings.filter(f => f.severity === 'UNKNOWN').map(f => f.message))];
          return <article key={option.id} className={blocked ? 'repair-blocked' : ''}><header><h4>{option.name}</h4><span>{blocked ? '有冲突' : proposal.validation.status === 'DRAFT' ? '待核实草案' : '时空约束已通过'}</span></header>
            <p>{proposal.summary}{option.action !== 'remove' ? ` · ${option.arrival}–${option.depart}` : ''}</p>
            {option.action === 'replace' && <p>原安排 {target.title} {target.timing ? `${localClock(target.timing.arrival)}–${localClock(target.timing.depart)}` : '时间待定'}；改动 1 项，其余活动保持原样。</p>}
            {option.action === 'remove' && <p>省去这项活动并直接到下一站；同行人仍需同意放弃活动。</p>}
            {option.alternateExhibit && occasion === 'add' && <p>按允许替换下午公园的安排核算。</p>}
            {review.walking !== null && <p>从调整处到当日结束的步行：{review.walking} 米。</p>}
            {review.notes.map(v => <p key={v}>{v}</p>)}
            {[...new Set(proposal.validation.findings.filter(f => f.severity === 'FAIL').map(f => f.message))].map(v => <p className="form-error" key={v}>{v}</p>)}
            {detail.length > 0 && <details><summary>{detail.length} 类资料待核实</summary><ul>{detail.map(v => <li key={v}>{v}</li>)}</ul></details>}
            {!option.simulated && <Button size="sm" variant="outline" disabled={busy} onClick={() => { setCustom(option); invalidate(); if (editor.current) { editor.current.open = true; editor.current.scrollIntoView({block:'start'}); } }}>补充这个备选</Button>}
            {!blocked && <Button size="sm" disabled={busy} onClick={() => void submit(review)}>{proposal.validation.status === 'DRAFT' ? '确认保存为草案' : '确认应用'}</Button>}
          </article>;
        })}
      </section>}
    </>}
    {error && <p role="alert" className="form-error">{error}</p>}
  </dialog>;
}


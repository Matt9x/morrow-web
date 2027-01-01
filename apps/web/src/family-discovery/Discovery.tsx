import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, Check, ChevronRight, X } from 'lucide-react';
import type { TripRequest } from '@morrow/web-core';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { travelSourceLinks } from '../family-sources.ts';
import { createOnlineMapAdapter, type OnlineMapConfig } from '../providers/online-map';
import { buildDiscoveryAgentPrompt, discoveryDraftRequest, measureDoorToDoor, snapshotWithMeasuredTravel, upsertCustomSnapshot } from './live.ts';
import { assess, asTrip, briefMembers, clarifier, easy, gentle, listed, parseBrief, rank, satisfies, themes, type Draft, type Member,
  type Rated, type Snapshot, type Theme, type Wish } from './decisions.ts';
import { persist, restore } from './storage.ts';
import './discovery.css';

export type StarterVisit = { dayIndex: number; title: string; provenance: 'SYNTHETIC' | 'USER' };
type Props = {
  onCreate: (request: TripRequest, starter?: StarterVisit[]) => Promise<void>;
  onClose: () => void;
  mapConfig?: OnlineMapConfig | null;
  modelAvailable?: boolean;
  onAskAgent?: (prompt: string, seed?: TripRequest) => void;
};
type NumberField = 'days' | 'people' | 'budget' | 'travelCap' | 'walkCap';
const asNumber = (s: string) => s === '' ? null : Number(s);
const labelMap: Record<string, string> = { days: '天数', people: '人数', budget: '全团预算', walkCap: '单日步行上限', travelCap: '门到门上限', returnBy: '最晚到家时间' };
const nextId = () => crypto.randomUUID();

function SourceLinks({ city }: { city: string }) {
  const refs = Object.hasOwn(travelSourceLinks, city) ? travelSourceLinks[city] : [];
  if (!refs.length) return null;
  return <div className="fd-links"><span>自行核查</span>{refs.map(ref => <a key={ref.url} href={ref.url} target="_blank" rel="noopener noreferrer">{ref.label} ↗</a>)}</div>;
}

function CandidateForm({ d, onSave, mapConfig }: { d: Draft; onSave: (c: Snapshot) => void; mapConfig?: OnlineMapConfig | null }) {
  const [message, setMessage] = useState('');
  const [city, setCity] = useState('');
  const [travel, setTravel] = useState('');
  const [source, setSource] = useState('');
  const [measuring, setMeasuring] = useState(false);
  const [measureNote, setMeasureNote] = useState('');
  const [measureError, setMeasureError] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  async function measureForm() {
    if (!mapConfig || measuring) return;
    const cleanCity = city.trim();
    if (!cleanCity) { setMeasureError('请先填写候选城市名称，再实测门到门。'); return; }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setMeasuring(true); setMeasureError(''); setMeasureNote('正在用高德查询门到门公共交通耗时…');
    try {
      const adapter = createOnlineMapAdapter(mapConfig);
      const measured = await measureDoorToDoor({ originCity: d.origin, targetCity: cleanCity, date: d.date }, adapter, controller.signal);
      if (controller.signal.aborted) return;
      setTravel(String(measured.minutes));
      setSource(measured.source);
      setMeasureNote(`已填入高德实测门到门 ${measured.minutes} 分钟与来源时间；全团费用、单日步行与到家时刻保持原录入值或待核。`);
    } catch (error) {
      if (controller.signal.aborted) return;
      setMeasureNote('');
      setMeasureError(error instanceof Error ? error.message : '门到门实测未完成，原有数值未改动。');
    } finally {
      if (abortRef.current === controller) setMeasuring(false);
    }
  }

  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const value = (k: string) => String(data.get(k) ?? '').trim();
    if (!d.origin.trim() || !d.date || !d.days || !d.people) { setMessage('请先填写出发地、日期、天数和人数。'); return; }
    if (!value('city') || !value('activity') || !value('source')) { setMessage('请填写城市、代表活动和资料来源。'); return; }
    onSave({ kind: 'entered', id: nextId(), city: value('city'), origin: d.origin.trim(), date: d.date, days: d.days,
      people: d.people, activity: value('activity'), source: value('source'), capturedAt: new Date().toISOString(), tags: data.getAll('tag') as Theme[],
      travel: asNumber(value('travel')), cost: asNumber(value('cost')), walk: asNumber(value('walk')), returnAt: value('home') || null });
    setMessage('已加入资料，可以重新比较。'); form.reset(); setCity(''); setTravel(''); setSource('');
    setMeasureNote(''); setMeasureError('');
  }
  return <details className="fd-details"><summary>补充或更新一座城市的资料</summary>
    <p>资料按上方的出发地、日期、人数和天数保存。未知数值留空，同城新记录会替换该城市当前适用的资料。</p>
    <form onSubmit={save} className="fd-grid">
      <label>候选城市<Input name="city" value={city} onChange={e => setCity(e.target.value)} required maxLength={50} placeholder="例如苏州" /></label>
      <label>代表活动<Input name="activity" required maxLength={150} placeholder="例如园林慢游半天" /></label>
      <label>单程门到门（分钟）<Input name="travel" type="number" min="0" step="1" value={travel} onChange={e => setTravel(e.target.value)} /></label>
      <label>全团总费用（元）<Input name="cost" type="number" min="0" step="1" /></label>
      <label>单日最多步行（米）<Input name="walk" type="number" min="0" step="1" /></label>
      <label>最后一天到家时刻<Input name="home" type="time" /></label>
      <fieldset className="fd-wide"><legend>已知体验</legend><div className="fd-tags">{themes.map(tag => <label key={tag}><input type="checkbox" name="tag" value={tag} /> {tag}</label>)}</div></fieldset>
      <label className="fd-wide">资料来源及核对日期<Input name="source" required maxLength={250} value={source} onChange={e => setSource(e.target.value)} placeholder="例如手工核对的班次、酒店报价及日期" /></label>
      <SourceLinks city={city.trim()} />
      {mapConfig
        ? <div className="fd-wide">
            <div className="fd-row">
              <Button type="button" size="sm" variant="outline" disabled={measuring} onClick={() => void measureForm()}>用高德实测单程门到门</Button>
              <span>仅填门到门耗时与来源（枢纽站间公共交通参考），不编造费用、步行或到家时刻</span>
            </div>
            {measureNote && <p className="fd-hint" role="status">{measureNote}</p>}
            {measureError && <p className="fd-warn" role="alert">{measureError}</p>}
          </div>
        : null}
      <div className="fd-wide fd-row"><Button size="sm" variant="outline" type="submit">保存候选资料</Button><span role="status">{message}</span></div>
    </form>
  </details>;
}

export function FitCard({ item, draft, selected, onSelect, onMeasure, measureDisabled }: { item: Rated; draft: Draft; selected: boolean; onSelect: () => void; onMeasure?: (item: Rated) => void; measureDisabled?: boolean }) {
  const c = item.card;
  const walking = c.walk === null ? '单日步行距离待核' : `这条线路单日最多走 ${c.walk} 米`;
  return <article className={'fd-card' + (selected ? ' fd-selected' : '')} aria-label={c.city + '方案'}>
    <div className="fd-card-head"><h3>{c.city}</h3><span>{c.kind === 'sample' ? '教学样例' : '自行录入'}</span></div>
    <p>{c.activity}</p>
    <dl className="fd-facts">{[
      ['门到门', c.travel === null ? '待核' : c.travel + ' 分钟'], ['全团费用', c.cost === null ? '待核' : '¥' + c.cost],
      ['单日步行', c.walk === null ? '待核' : c.walk + ' 米'],
    ].map(([label, val]) => <div key={label}><dt>{label}</dt><dd>{val}</dd></div>)}</dl>
    {draft.members.filter(m => m.wish !== '都可以').map(m => <p className="fd-fit" key={m.id}>{m.name || '同行人'}想要{m.wish} · {m.wish === gentle ? walking : satisfies(c, m.wish) ? '这份安排包含' : '这份资料未体现'}</p>)}
    <details className="fd-evidence"><summary>查看依据</summary><p>{c.source} · {c.date} 起 {c.days} 天，{c.people} 人。{c.returnAt ? '最后一天预计 ' + c.returnAt + ' 到家。' : '缺少最后一天到家时刻。'}{c.capturedAt && '录入时间 ' + new Date(c.capturedAt).toLocaleString('zh-CN') + '。'}</p><SourceLinks city={c.city} /></details>
    <Button variant={selected ? 'default' : 'outline'} aria-pressed={selected} onClick={onSelect}>{selected && <Check />} {selected ? '已选' : '选择'}{c.city}</Button>
    {onMeasure && <Button type="button" size="sm" variant="ghost" disabled={measureDisabled} onClick={() => onMeasure(item)} aria-label={`用高德实测${c.city}单程门到门`}>用高德实测单程门到门</Button>}
  </article>;
}

export default function Discovery({ onCreate, onClose, mapConfig, modelAvailable = false, onAskAgent }: Props) {
  const [d, setD] = useState<Draft>(restore);
  const [step, setStep] = useState<'edit' | 'compare'>('edit');
  const [selected, setSelected] = useState('');
  const [showThird, setShowThird] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cardMeasureBusy, setCardMeasureBusy] = useState(false);
  const [cardNotice, setCardNotice] = useState('');
  const [cardError, setCardError] = useState('');
  const cardAbort = useRef<AbortController | null>(null);
  useEffect(() => () => cardAbort.current?.abort(), []);

  async function measureCard(item: Rated) {
    if (!mapConfig || cardMeasureBusy) return;
    cardAbort.current?.abort();
    const controller = new AbortController();
    cardAbort.current = controller;
    setCardMeasureBusy(true); setCardError(''); setCardNotice(`正在为${item.card.city}实测门到门…`);
    try {
      const adapter = createOnlineMapAdapter(mapConfig);
      const measured = await measureDoorToDoor({ originCity: d.origin, targetCity: item.card.city, date: d.date }, adapter, controller.signal);
      if (controller.signal.aborted) return;
      const updated = snapshotWithMeasuredTravel(item.card, d, measured);
      setD(old => upsertCustomSnapshot(old, updated));
      setCardNotice(`已将${item.card.city}门到门更新为高德实测 ${measured.minutes} 分钟（枢纽站间公共交通参考；来源：${measured.source}）。全团费用、单日步行与到家时刻保持${item.card.kind === 'entered' ? '原录入值' : '待核实'}。`);
    } catch (error) {
      if (controller.signal.aborted) return;
      setCardNotice('');
      setCardError(error instanceof Error ? error.message : '门到门实测未完成，原有资料未改动。');
    } finally {
      if (cardAbort.current === controller) setCardMeasureBusy(false);
    }
  }

  function askAgent() {
    if (!onAskAgent) return;
    const candidates = listed(d);
    onAskAgent(buildDiscoveryAgentPrompt(d, candidates), discoveryDraftRequest(d, candidates));
  }
  const creating = useRef(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [storageOk, setStorageOk] = useState(true);
  const dialog = useRef<HTMLDialogElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = dialog.current; const previous = document.activeElement;
    el?.showModal();
    return () => { el?.close(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  useEffect(() => { try { persist(d); setStorageOk(true); } catch { setStorageOk(false); } }, [d]);
  useEffect(() => { scroll.current?.scrollTo(0, 0); }, [step]);
  const update = (patch: Partial<Draft>) => { setD(old => ({ ...old, focus: '', rejected: [], ...patch })); setSelected(''); setError(''); };
  function member(id: string, patch: Partial<Member>) { update({ members: d.members.map(m => m.id === id ? { ...m, ...patch } : m) }); }
  const num = (label: string, key: NumberField, min: number, max: number, nullable = false) => <label>{label}<Input type="number" min={min} max={max} step="1" required={!nullable} value={d[key] ?? ''}
    onChange={e => update({ [key]: asNumber(e.target.value) ?? (nullable ? null : 0) })} /></label>;
  const items = listed(d).map(c => assess(d, c));
  const eligible = rank(items, d.focus);
  const visible = eligible.slice(0, showThird ? 3 : 2);
  const questions = clarifier(items, d);
  const active = visible.find(x => x.card.id === selected);
  function compare() {
    if (d.notes.trim() && d.notes !== d.appliedBrief) { applyBrief(); return; }
    if (!d.origin.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(d.date) || !Number.isInteger(d.days) || d.days < 1 || d.days > 3 ||
      !Number.isInteger(d.people) || d.people < 1 || d.people > 100) { setError('请填写出发城市、有效日期、1–3 天和 1–100 人。'); return; }
    if ([d.budget,d.travelCap,d.walkCap,...d.members.map(m => m.walkCap)].some(v => v !== null && (!Number.isSafeInteger(v) || v < 0 || v > 10000000))) {
      setError('底线数值须为合理范围内的非负整数，未知可留空。'); return;
    }
    setError(''); setStep('compare');
  }
  async function confirm() {
    if (!active || creating.current) return;
    creating.current = true; setBusy(true); setError('');
    try {
      await onCreate(asTrip(d, active.card), [{ dayIndex: 0, title: active.card.activity, provenance: active.card.kind === 'sample' ? 'SYNTHETIC' : 'USER' }]);
      onClose();
    }
    catch (err) { setError(err instanceof Error ? err.message : '创建未完成。草案仍保存在此设备。'); }
    finally { creating.current = false; setBusy(false); }
  }
  function applyBrief(): boolean {
    const patch = parseBrief(d.notes);
    const extracted = briefMembers(d.notes);
    if (!Object.keys(patch).length && !extracted.length) {
      update({ appliedBrief: d.notes, members: d.members.filter(m => !m.id.startsWith('brief-')) });
      setNotice('未识别出可计算的条件，请在下方填写并确认后比较。'); return false;
    }
    const kept = d.members.filter(m => !m.id.startsWith('brief-'));
    const members = [...kept, ...extracted.filter(s => !kept.some(m => m.wish === s.wish))];
    update({ ...patch, members, appliedBrief: d.notes });
    const fields = [...Object.keys(patch).map(k => labelMap[k]), ...extracted.map(m => m.wish)];
    setNotice('已识别 ' + fields.join('、') + '。请核对下方条件，其余文字仍待你补充，再点击比较。'); return true;
  }
  return <dialog ref={dialog} aria-labelledby="fd-title" className="setup-dialog fd-dialog" onCancel={e => { e.preventDefault(); if (!creating.current) onClose(); }}>
    <header><div><h2 id="fd-title">{step === 'edit' ? '还没想好去哪' : '比较目的地'}</h2><p>{step === 'edit' ? '从家人的想法开始，看看有哪些地方值得商量。' : '先看能守住底线的选择，再决定想要的体验。'}</p></div>
      <Button variant="ghost" size="icon" aria-label="关闭目的地选择" disabled={busy} onClick={onClose}><X /></Button></header>
    <div className="fd-scroll" ref={scroll}>
      {!storageOk && <p role="alert" className="fd-warn">此浏览器暂时无法保存发现草案，关闭后可能丢失。</p>}
      {step === 'edit' ? <>
        <label className="fd-block">用一句话说说这趟旅行<Input value={d.notes} maxLength={600} placeholder="例如 3人，预算2400元，门到门120分钟，每天步行4000米" onChange={e => { update({ notes: e.target.value }); setNotice(''); }} /></label>
        <div className="fd-row"><Button size="sm" variant="secondary" disabled={!d.notes.trim()} onClick={applyBrief}>从这句话提取条件</Button><span role="status">{notice}</span></div>
        <h3>出行条件</h3><div className="fd-grid">
          <label>出发城市<Input value={d.origin} onChange={e => update({ origin: e.target.value })} maxLength={50} /></label>
          <label>出发日期<Input type="date" value={d.date} onChange={e => update({ date: e.target.value })} /></label>
          {num('天数','days',1,3)}{num('同行人数','people',1,100)}
          {num('全团预算上限（元）','budget',0,10000000,true)}{num('单程门到门上限（分钟）','travelCap',0,10000000,true)}
          {num('单日步行上限（米）','walkCap',0,10000000,true)}
          <label>最后一天最晚到家<Input type="time" value={d.returnBy} onChange={e => update({ returnBy: e.target.value })} /></label>
        </div>
        <h3>每个人在意什么</h3>
        {d.members.map(m => <div className="fd-member" key={m.id}>
          <label>同行人<Input maxLength={40} value={m.name} onChange={e => member(m.id, { name: e.target.value })} /></label>
          <label>期待<select value={m.wish} onChange={e => member(m.id, { wish: e.target.value as Wish })}>{['都可以',gentle,easy,...themes].map(t => <option key={t}>{t}</option>)}</select></label>
          <label>个人单日步行上限（米）<Input type="number" min="0" step="1" value={m.walkCap ?? ''} onChange={e => member(m.id, { walkCap: asNumber(e.target.value) })} placeholder="可留空" /></label>
          <Button size="icon-sm" variant="ghost" aria-label={'移除' + (m.name || '同行人')} onClick={() => update({ members: d.members.filter(x => x.id !== m.id) })}><X /></Button>
        </div>)}
        <Button size="sm" variant="outline" onClick={() => update({ members: [...d.members, { id: nextId(), name: '', wish: '都可以', walkCap: null }] })}>添加一位同行人的意见</Button>
        <h3>目的地资料</h3>
        {!mapConfig && <p className="fd-hint">配置高德/模型后可实测单程门到门与在线 Agent 对比（当前离线，使用内置教学快照或自行录入）。</p>}
        <label className="fd-block">比较范围<select value={d.scope} onChange={e => update({ scope: e.target.value as Draft['scope'] })}><option value="all">周边六城与我的候选</option><option value="three">仅苏州、嘉兴、无锡</option><option value="own">仅我录入的候选</option></select></label>
        <p className="fd-hint">内置资料为上海出发、2026 年 11 月 21 日起两天三人的教学快照，无实时查询。换出发地可自行录入候选。资料按本次人数和日期核对。</p>
        {d.scope === 'three' && <label className="fd-check"><input type="checkbox" checked={d.maskJiaxing} onChange={e => update({ maskJiaxing: e.target.checked })} />模拟嘉兴门到门时间缺失</label>}
        <CandidateForm d={d} mapConfig={mapConfig} onSave={c => update(upsertCustomSnapshot(d, c))} />
      </> : <>
        {questions.length > 0 && <section className="fd-question"><h3>哪种体验最值得优先？</h3><p>不同回答会改变首选城市。可以一起商量，也可以直接选。</p><div className="fd-row">{[...questions,'都可以' as const].map(t => <Button key={t} size="sm" variant="outline" onClick={() => update({ focus: t, rejected: d.rejected })}>{t}</Button>)}</div></section>}
        {d.focus && <div className="fd-row"><span>共同偏好 · {d.focus}</span><Button size="sm" variant="link" onClick={() => update({ focus: '', rejected: d.rejected })}>重新选择偏好</Button></div>}
        {mapConfig ? <>
          {cardNotice && <p className="fd-hint" role="status">{cardNotice}</p>}
          {cardError && <p className="fd-warn" role="alert">{cardError}</p>}
        </> : <p className="fd-hint">配置高德/模型后可实测单程门到门与在线 Agent 对比（当前保持离线快照）。</p>}
        {visible.length > 0 ? <><div className="fd-cards">{visible.map(item => <FitCard item={item} key={item.card.id} draft={d} selected={selected === item.card.id} onSelect={() => setSelected(item.card.id)}
          onMeasure={mapConfig ? itemArg => void measureCard(itemArg) : undefined} measureDisabled={cardMeasureBusy || busy} />)}</div>
          <div className="fd-row">{!showThird && eligible.length > 2 && <Button variant="link" onClick={() => setShowThird(true)}>再看一个候选</Button>}
          <Button variant="link" onClick={() => { setD(old => ({ ...old, rejected: [...new Set([...old.rejected, ...visible.map(r => r.card.id)])] })); setSelected(''); }}>这几个都不想去</Button></div></> :
          <p className="fd-warn">{items.length ? '按当前条件没有可以直接选择的方案。可回到条件页补资料，或由家人决定是否修改底线。' : '这个出发地还没有候选资料。请返回录入至少一座城市。'}</p>}
        {items.filter(i => i.status !== 'possible').map(i => <div className="fd-outcome" key={i.card.id}><strong>{i.card.city} · {{ unknown: '待核实', excluded: '不符合底线', rejected: '家人暂不考虑', possible: '' }[i.status]}</strong>
          <p>{[...i.problems,...i.missing].join('；') || '本次未选择。'}</p>
          {i.status === 'unknown' && <SourceLinks city={i.card.city} />}
          {i.status === 'unknown' && mapConfig && <div className="fd-row"><Button type="button" size="sm" variant="outline" disabled={cardMeasureBusy || busy}
            aria-label={`用高德实测${i.card.city}单程门到门`} onClick={() => void measureCard(i)}>用高德实测单程门到门</Button><small className="fd-hint">仅补门到门耗时（枢纽站间公共交通参考），其余资料保持待核实</small></div>}
          {i.status === 'rejected' && <Button size="sm" variant="link" onClick={() => update({ rejected: d.rejected.filter(id => id !== i.card.id), focus: d.focus })}>重新考虑{i.card.city}</Button>}</div>)}
        <p className="fd-hint">{active ? '确认后将“' + active.card.activity + '”带入第一天，具体地点、时刻和费用待核。' : '选中方案后可预览将带入第一天的活动。'}共同约束会随行程保存。</p>
      </>}
      {error && <p role="alert" className="fd-warn">{error}</p>}
    </div>
    <footer>{step === 'edit' ? <><Button variant="outline" onClick={onClose}>保存并关闭</Button><Button onClick={compare}>比较目的地 <ChevronRight /></Button></> :
      <><Button variant="outline" disabled={busy} onClick={() => { setStep('edit'); setError(''); }}><ArrowLeft /> 修改条件</Button>
        {modelAvailable && onAskAgent && <Button type="button" variant="outline" disabled={busy || cardMeasureBusy} onClick={askAgent}>让向野 Agent 进一步对比并排行程</Button>}
        <Button disabled={!active || busy} onClick={() => void confirm()}>{busy ? '正在创建…' : '确认目的地并创建行程'}</Button></>}</footer>
  </dialog>;
}


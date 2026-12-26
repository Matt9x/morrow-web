import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ArrowLeft, Check, ChevronDown, CircleAlert, FilePlus2, Lock, LockOpen, Ticket, X } from 'lucide-react';
import type { TripRequest } from '@morrow/web-core';
import type { ItineraryDraft, ItineraryItem, ItineraryProtectionReason, ItineraryTime } from '@morrow/domain';
import { parseItineraryText } from '@morrow/domain';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { NativeDialog } from '../components/native-dialog';
import { buildTripRequest, constraintCount, emptySetupDraft, hasRhythm, isCalendarDate, rhythmPresets, toggleRhythm, type SetupDraft, type SetupTab } from './draft';
import type { ImportedStop, ImportedTripInput } from '../trip-import/build';
import './trip-setup.css';

type Props = {
  initialTab?: SetupTab;
  onClose: () => void;
  onCreate: (request: TripRequest) => void;
  onImport: (input: ImportedTripInput) => void | Promise<void>;
};

type PasteView = 'input' | 'preview';

const tabs: { id: SetupTab; label: string; icon: typeof FilePlus2 }[] = [
  { id: 'blank', label: '新建空白行程', icon: FilePlus2 },
  { id: 'paste', label: '粘贴已有行程', icon: Ticket },
];

const PROTECTION_REASON_LABELS: Record<ItineraryProtectionReason, string> = {
  booking: '已订车次或住宿',
  transit: '已订交通',
  appointment: '已预约',
  completed: '已完成',
  manual: '手动锁定',
};

const SAMPLE_ITINERARY = `杭州 2 日行程（2026-12-20 出发）
Day 1
08:15 深圳北 → 杭州东 G100（已订）
11:00 入住西湖边民宿
14:00～16:30 浙江省博物馆（已预约）
18:30前 河坊街吃晚饭
Day 2
09:30-11:00 灵隐寺
14:00出发 龙井村`;

function todayIso(): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

function shiftDate(value: string, amount: number): string {
  if (!isCalendarDate(value)) return '';
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day + amount));
  return date.toISOString().slice(0, 10);
}

function dayDateLabel(value: string): string {
  if (!isCalendarDate(value)) return '';
  const [, month, day] = value.split('-').map(Number) as [number, number, number];
  return `${month} 月 ${day} 日`;
}

function timeLabel(time: ItineraryTime | null): ReactNode {
  if (!time) return '时间待定';
  if (time.start && time.end) return <span className="num">{time.start}–{time.end}</span>;
  if (time.start) return <><span className="num">{time.start}</span> 起</>;
  if (time.end) return <><span className="num">{time.end}</span> 前</>;
  return '时间待定';
}

function moneyLabel(minor: number | null, kind: 'per-person' | 'total' | null): ReactNode {
  if (minor === null) return null;
  const amount = <span className="num">¥{(minor / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}</span>;
  return kind === 'per-person' ? <>人均 {amount}</> : amount;
}

export default function TripSetup({ initialTab = 'blank', onClose, onCreate, onImport }: Props) {
  const [tab, setTab] = useState<SetupTab>(initialTab);
  const [draft, setDraft] = useState<SetupDraft>(emptySetupDraft);
  const [pasteText, setPasteText] = useState('');
  const [pasteView, setPasteView] = useState<PasteView>('input');
  const [parsed, setParsed] = useState<ItineraryDraft | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [lockOverrides, setLockOverrides] = useState<Record<string, boolean>>({});
  const [importCity, setImportCity] = useState('');
  const [importDate, setImportDate] = useState('');
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);
  const tabRefs = useRef<Partial<Record<SetupTab, HTMLButtonElement | null>>>({});
  const pasteRef = useRef<HTMLTextAreaElement | null>(null);
  const previewRef = useRef<HTMLElement | null>(null);
  const count = constraintCount(draft);

  useEffect(() => {
    if (tab !== 'paste') return;
    if (pasteView === 'preview') previewRef.current?.focus();
    else pasteRef.current?.focus();
  }, [tab, pasteView]);

  const update = (patch: Partial<SetupDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setMessages([]);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const result = buildTripRequest(draft);
    if (!result.ok) { setMessages(result.messages); return; }
    setMessages([]);
    onCreate(result.request);
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next: SetupTab = tab === 'blank' ? 'paste' : 'blank';
    setTab(next);
    tabRefs.current[next]?.focus();
  };

  const parsePaste = () => {
    const result = parseItineraryText(pasteText, { startDate: todayIso() });
    setParsed(result);
    setLockOverrides({});
    setImportCity(result.city ?? '');
    setImportDate(result.startDate ?? todayIso());
    setImportErrors([]);
    setSelected(new Set(result.days.flatMap((day) => day.items.map((item) => item.id))));
    if (!result.stats.itemCount) {
      setImportErrors([result.warnings[0]?.message ?? '没有识别出可导入的行程条目。']);
      setPasteView('input');
      return;
    }
    setPasteView('preview');
  };

  const items = parsed?.days.flatMap((day) => day.items) ?? [];
  const itemById = new Map(items.map((item) => [item.id, item]));
  const isLockedItem = (item: ItineraryItem): boolean => lockOverrides[item.id] ?? Boolean(item.suggestedProtection?.locked);
  const lockedCount = items.filter(isLockedItem).length;
  const selectedCount = items.filter((item) => selected.has(item.id)).length;

  const toggleSelected = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    setImportErrors([]);
  };

  const toggleLock = (item: ItineraryItem) => {
    setLockOverrides((current) => ({ ...current, [item.id]: !isLockedItem(item) }));
  };

  const confirmImport = async () => {
    if (!parsed || submitting) return;
    const errors: string[] = [];
    if (!importCity.trim()) errors.push('请填写城市。');
    if (!isCalendarDate(importDate)) errors.push('请选择有效的出发日期。');
    if (parsed.dayCount > 7) errors.push('粘贴行程超过 7 天，请拆分后再导入。');
    if (!selectedCount) errors.push('至少保留一项要导入的安排。');
    if (errors.length) { setImportErrors(errors); return; }
    const stops: ImportedStop[] = parsed.days.flatMap((day) => day.items
      .filter((item) => selected.has(item.id))
      .map((item) => ({
        itemId: item.id,
        dayIndex: day.index,
        title: item.title,
        startTime: item.time?.start ?? null,
        endTime: item.time?.end ?? null,
        costMinor: item.costMinor,
        locked: isLockedItem(item),
        protectionReason: isLockedItem(item) ? item.suggestedProtection?.reason ?? 'manual' : undefined,
      })));
    setImportErrors([]);
    setSubmitting(true);
    try { await onImport({ city: importCity.trim(), startDate: importDate, dayCount: parsed.dayCount, stops }); }
    finally { setSubmitting(false); }
  };

  const pastePanel = <section id="setup-panel-paste" role="tabpanel" aria-labelledby="setup-tab-paste" hidden={tab !== 'paste'} className="setup-panel setup-paste">
    {pasteView === 'input' ? <>
      <div className="setup-paste-field">
        <label htmlFor="setup-paste-text">粘贴内容</label>
        <Textarea ref={pasteRef} id="setup-paste-text" rows={7} value={pasteText} onChange={(event) => { setPasteText(event.target.value); setParsed(null); setImportErrors([]); }}
          placeholder={'例如：\n12 月 20 日 08:15 深圳北 → 杭州东 G100（已订）\n入住西湖边民宿\nDay 2 09:30-11:00 灵隐寺'} />
      </div>
      <div className="setup-paste-tools">
        <Button type="button" variant="outline" size="sm" onClick={() => { setPasteText(SAMPLE_ITINERARY); setImportErrors([]); }}>填入示例文本</Button>
        <span>离线解析</span>
      </div>
      {importErrors.length > 0 && <div className="setup-errors" role="alert">
        <strong>还差一点：</strong>
        <ul>{importErrors.map((message) => <li key={message}>{message}</li>)}</ul>
      </div>}
      {parsed && parsed.stats.itemCount === 0 && parsed.warnings.length > 0 && <details className="import-warnings" open>
        <summary><CircleAlert aria-hidden="true" />有 {parsed.warnings.length} 行需要你核对</summary>
        <ul>{parsed.warnings.map((warning, index) => <li key={`${warning.lineNumber}-${index}`}>
          <span>{warning.lineNumber ? `第 ${warning.lineNumber} 行` : '提示'}</span>
          <p>{warning.message}</p>
          {warning.rawText && <small>{warning.rawText}</small>}
        </li>)}</ul>
      </details>}
    </> : parsed && <ImportPreview parsed={parsed} items={items} itemById={itemById} selected={selected} locked={isLockedItem} importCity={importCity} importDate={importDate}
      errors={importErrors} previewRef={previewRef} onCity={(value) => { setImportCity(value); setImportErrors([]); }} onDate={(value) => { setImportDate(value); setImportErrors([]); }} onToggleSelected={toggleSelected} onToggleLock={toggleLock} />}
  </section>;

  return <NativeDialog labelledBy="setup-title" className="trip-setup-dialog" onClose={onClose}>
    <header>
      <div><h2 id="setup-title">新建一段行程</h2></div>
      <Button variant="ghost" size="icon" aria-label="关闭" onClick={onClose}><X /></Button>
    </header>

    <div className="setup-tabs" role="tablist" aria-label="新建行程方式">
      {tabs.map(({ id, label, icon: Icon }) => <button key={id} type="button" role="tab" id={`setup-tab-${id}`} aria-selected={tab === id}
        aria-controls={id === 'blank' ? 'trip-setup-form' : 'setup-panel-paste'} tabIndex={tab === id ? 0 : -1} ref={(element) => { tabRefs.current[id] = element; }}
        onClick={() => setTab(id)} onKeyDown={onTabKeyDown}><Icon aria-hidden="true" /><span>{label}</span></button>)}
    </div>

    <div className="setup-panels">
      <form id="trip-setup-form" role="tabpanel" aria-labelledby="setup-tab-blank" hidden={tab !== 'blank'} className="setup-panel" onSubmit={submit} noValidate>
        <div className="form-grid setup-core">
          <label className="setup-field-wide">城市<Input {...(initialTab === 'blank' ? { 'data-initial-focus': true } : {})} value={draft.city} onChange={(event) => update({ city: event.target.value })} placeholder="例如杭州" autoComplete="off" /></label>
          <label className="setup-field-wide">出发日期<Input type="date" value={draft.startDate} onChange={(event) => update({ startDate: event.target.value })} /></label>
          <label>行程天数<select className="select-field" value={draft.dayCount} onChange={(event) => update({ dayCount: event.target.value })}><option value="">选择天数</option>{Array.from({ length: 7 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1} 天</option>)}</select></label>
          <label>同行人数<Input type="number" min="1" max="100" inputMode="numeric" value={draft.people} onChange={(event) => update({ people: event.target.value })} placeholder="填写人数" /></label>
        </div>

        <div className="setup-rhythm">
          <div className="setup-rhythm-head"><span>快捷节奏</span></div>
          <div className="setup-chips" role="group" aria-label="快捷节奏">
            {rhythmPresets.map((preset) => {
              const active = hasRhythm(draft, preset);
              return <button key={preset} type="button" className="setup-chip" aria-pressed={active} onClick={() => update(toggleRhythm(draft, preset))}>
                {active && <Check aria-hidden="true" />}{preset}
              </button>;
            })}
          </div>
          <p className="setup-sync" aria-live="polite">{draft.preferences.trim() ? '已同步' : '同步至偏好'}</p>
        </div>

        <details className="setup-advanced">
          <summary>
            <span className="setup-advanced-title"><strong>更多约束</strong><small>预算 · 步行 · 住宿</small></span>
            <span className="setup-advanced-count" data-count={count} aria-live="polite">已设 {count} 项</span>
            <ChevronDown className="setup-chevron" aria-hidden="true" />
          </summary>
          <div className="setup-advanced-body">
            <div className="form-grid">
              <label>每日开始时间<Input type="time" value={draft.dailyStart} onChange={(event) => update({ dailyStart: event.target.value })} /></label>
              <label>每日结束时间<Input type="time" value={draft.dailyEnd} onChange={(event) => update({ dailyEnd: event.target.value })} /></label>
              <label className="wide-field">住宿地点<Input value={draft.hotel} onChange={(event) => update({ hotel: event.target.value })} placeholder="选填" /></label>
              <label>住宿预算（元）<Input type="number" min="0" inputMode="decimal" value={draft.hotelCost} onChange={(event) => update({ hotelCost: event.target.value })} placeholder="选填" /></label>
              <label>总预算（元）<Input type="number" min="0" inputMode="decimal" value={draft.budget} onChange={(event) => update({ budget: event.target.value })} placeholder="选填" /></label>
              <label>最多步行（米）<Input type="number" min="0" inputMode="numeric" value={draft.maxWalk} onChange={(event) => update({ maxWalk: event.target.value })} placeholder="选填" /></label>
              <label>最多换乘次数<Input type="number" min="0" inputMode="numeric" value={draft.maxTransfers} onChange={(event) => update({ maxTransfers: event.target.value })} placeholder="选填" /></label>
              <label className="wide-field">必去地点<Input value={draft.mustVisit} onChange={(event) => update({ mustVisit: event.target.value })} placeholder="逗号分隔" /></label>
              <div className="wide-field setup-pref-group">
                <span className="setup-pref-title">详细偏好与节奏<small>逗号分隔</small></span>
                <Input aria-label="详细偏好与节奏" value={draft.preferences} onChange={(event) => update({ preferences: event.target.value })} placeholder="例如慢节奏、博物馆、少走路" />
                <Textarea aria-label="补充说明" rows={2} value={draft.naturalLanguage} onChange={(event) => update({ naturalLanguage: event.target.value })} placeholder="补充说明" />
              </div>
            </div>
          </div>
        </details>

        {messages.length > 0 && <div className="setup-errors" role="alert">
          <strong>还差一点：</strong>
          <ul>{messages.map((message) => <li key={message}>{message}</li>)}</ul>
        </div>}
      </form>

      {pastePanel}
    </div>

    <footer>
      {tab === 'blank' ? <>
        <Button variant="outline" type="button" onClick={onClose}>取消</Button>
        <Button type="submit" form="trip-setup-form"><Check data-icon="inline-start" />创建行程</Button>
      </> : pasteView === 'input' ? <>
        <Button variant="outline" type="button" onClick={onClose}>取消</Button>
        <Button type="button" onClick={parsePaste} disabled={!pasteText.trim()}>解析为行程草案</Button>
      </> : <>
        <Button variant="outline" type="button" onClick={() => { setPasteView('input'); setImportErrors([]); }} disabled={submitting}><ArrowLeft data-icon="inline-start" />返回修改</Button>
        <Button type="button" onClick={() => void confirmImport()} disabled={!selectedCount || submitting}><Check data-icon="inline-start" />{submitting ? '正在创建…' : '确认创建行程'}</Button>
      </>}
    </footer>
  </NativeDialog>;
}

function ImportPreview({ parsed, items, itemById, selected, locked, importCity, importDate, errors, previewRef, onCity, onDate, onToggleSelected, onToggleLock }: {
  parsed: ItineraryDraft;
  items: ItineraryItem[];
  itemById: Map<string, ItineraryItem>;
  selected: Set<string>;
  locked: (item: ItineraryItem) => boolean;
  importCity: string;
  importDate: string;
  errors: string[];
  previewRef: RefObject<HTMLElement | null>;
  onCity: (value: string) => void;
  onDate: (value: string) => void;
  onToggleSelected: (id: string) => void;
  onToggleLock: (item: ItineraryItem) => void;
}) {
  const lockedCount = items.filter(locked).length;
  return <section className="setup-import-preview" ref={previewRef} tabIndex={-1} aria-labelledby="import-preview-title">
    <div className="import-summary" role="status" aria-live="polite">
      <div>
        <strong id="import-preview-title">行程草案</strong>
        <p>识别出 <span className="num">{parsed.dayCount}</span> 天 · <span className="num">{items.length}</span> 个地点 · <span className="num">{lockedCount}</span> 项已锁定 · <span className="num">{items.length}</span> 项待核实</p>
      </div>
      <Badge variant="secondary">本地规则解析</Badge>
    </div>

    <div className="setup-import-meta">
      <label>城市<Input value={importCity} onChange={(event) => onCity(event.target.value)} placeholder="例如杭州" /></label>
      <label>出发日期<Input type="date" value={importDate} onChange={(event) => onDate(event.target.value)} /></label>
    </div>

    {errors.length > 0 && <div className="setup-errors" role="alert">
      <strong>还差一点：</strong>
      <ul>{errors.map((message) => <li key={message}>{message}</li>)}</ul>
    </div>}

    <div className="import-days">
      {parsed.days.map((day) => {
        const date = shiftDate(importDate, day.index);
        const dayItems = day.items.filter((item) => itemById.has(item.id));
        if (!dayItems.length) return null;
        return <section className="import-day" key={day.index} aria-labelledby={`import-day-${day.index}`}>
          <div className="import-day-head">
            <h3 id={`import-day-${day.index}`}>第 {day.index + 1} 天</h3>
            {(date || day.label) && <span>{date ? dayDateLabel(date) : day.label}</span>}
          </div>
          <ul className="import-list">
            {dayItems.map((item) => {
              const isSelected = selected.has(item.id);
              const isProtected = locked(item);
              const reason = item.suggestedProtection?.reason ?? 'manual';
              return <li className={`import-item${isSelected ? '' : ' is-unselected'}`} key={item.id} data-import-item={item.id}>
                <input type="checkbox" className="import-check" checked={isSelected} onChange={() => onToggleSelected(item.id)} aria-label={`导入「${item.title}」`} />
                <div className="import-item-body">
                  <div className="import-item-head">
                    <span className="import-time">{timeLabel(item.time)}</span>
                    <strong>{item.title}</strong>
                  </div>
                  <div className="import-item-meta">
                    <Badge variant="secondary" className="import-unknown">待核实</Badge>
                    {item.costMinor !== null && <span>{moneyLabel(item.costMinor, item.costKind)}</span>}
                    <span>原文第 <span className="num">{item.lineNumber}</span> 行</span>
                  </div>
                  <details className="import-raw">
                    <summary>查看原文</summary>
                    <p>{item.rawText}</p>
                  </details>
                </div>
                <button type="button" className={`import-lock${isProtected ? ' is-locked' : ''}`} aria-pressed={isProtected} data-cursor="stamp" data-cursor-label={isProtected ? '解锁' : '锁定'} data-cursor-tone={isProtected ? 'release' : undefined}
                  aria-label={`${isProtected ? '解除' : '锁定'}「${item.title}」`} title={isProtected ? `已保护：${PROTECTION_REASON_LABELS[reason]}` : '锁定这一项的时间和地点'}
                  onClick={() => onToggleLock(item)}>{isProtected ? <Lock /> : <LockOpen />}</button>
              </li>;
            })}
          </ul>
        </section>;
      })}
    </div>

    {parsed.warnings.length > 0 && <details className="import-warnings" open={!items.length}>
      <summary><CircleAlert aria-hidden="true" />有 {parsed.warnings.length} 行需要你核对</summary>
      <ul>{parsed.warnings.map((warning, index) => <li key={`${warning.lineNumber}-${index}`}>
        <span>{warning.lineNumber ? `第 ${warning.lineNumber} 行` : '提示'}</span>
        <p>{warning.message}</p>
        {warning.rawText && <small>{warning.rawText}</small>}
      </li>)}</ul>
    </details>}
  </section>;
}

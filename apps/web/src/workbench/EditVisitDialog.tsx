import { useState } from 'react';
import { Check, Lock, X } from 'lucide-react';
import { amountText, currencyUnit, isLocked, localInstant, parseAmount, tripClock } from '@morrow/web-core';
import type { PlanChange, TripDocument } from '@morrow/web-core';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeDialog } from '@/components/native-dialog';
import { BookingLinks } from '../booking/BookingDialog';
import { placeFresh, placeFreshness, placeSourceLabel } from './shared';

type EditVisitDialogProps = {
  doc: TripDocument; target: string; title: string;
  setTitle: (title: string) => void; onClose: () => void; onSave: (changes: PlanChange[]) => void;
};

export function EditVisitDialog(props: EditVisitDialogProps) {
  const visit = props.doc.core.visits.find((v) => v.id === props.target);
  if (!visit) return null;
  return <EditVisitDialogBody {...props} visit={visit} />;
}

function EditVisitDialogBody({ doc, target, visit, title, setTitle, onClose, onSave }: EditVisitDialogProps & { visit: TripDocument['core']['visits'][number] }) {
  const [mustVisit, setMustVisit] = useState(Boolean(doc.visitDetails[target]?.mustVisit));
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

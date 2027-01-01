import { useState } from 'react';
import { Lock } from 'lucide-react';
import { amountText, currencyUnit, isLocked, localInstant, parseAmount, tripClock, type PlanChange, type TripDocument } from '@morrow/web-core';
import { Input } from '@/components/ui/input';
import { BookingLinks } from '../booking/BookingDialog';
import { EditFormDialog, type EditActions } from './EditFormDialog';
import { placeFresh, placeFreshness, placeSourceLabel } from './shared';

type EditVisitDialogProps = EditActions & {
  doc: TripDocument; target: string; title: string; setTitle: (title: string) => void;
};
type Visit = TripDocument['core']['visits'][number];

export function EditVisitDialog(props: EditVisitDialogProps) {
  const visit = props.doc.core.visits.find(v => v.id === props.target);
  if (!visit) return null;
  return <EditVisitDialogBody key={`${props.doc.id}:${visit.id}`} {...props} visit={visit} />;
}

function EditVisitDialogBody({ doc, target, visit, title, setTitle, onClose, onSave }: EditVisitDialogProps & { visit: Visit }) {
  const { currency, timeZone } = doc.core.trip;
  const details = doc.visitDetails[target];
  const source = doc.placeDetails[visit.placeId];
  const locked = isLocked(details?.protection);
  const [targetDayId, setTargetDayId] = useState(visit.dayId);
  const day = doc.core.days.find(d => d.id === targetDayId);
  const dayDate = day?.date ?? doc.request.startDate;
  const [mustVisit, setMustVisit] = useState(Boolean(details?.mustVisit));
  const [arrival, setArrival] = useState(tripClock(visit.timing?.arrival, timeZone));
  const [depart, setDepart] = useState(tripClock(visit.timing?.depart, timeZone));
  const [stay, setStay] = useState(visit.minimumStayMinutes?.toString() ?? '');
  const [cost, setCost] = useState(amountText(details?.costMinor, currency));
  const [walk, setWalk] = useState(details?.internalWalkMeters?.toString() ?? '');
  const [openingStart, setOpeningStart] = useState(details?.openingWindow?.start ?? '');
  const [openingEnd, setOpeningEnd] = useState(details?.openingWindow?.end ?? '');

  function draft(): PlanChange[] | string {
    if (!day) return '目标日期不存在，请重新选择。';
    if (!title.trim()) return '请填写行程中显示的名称。';
    const costMinor = parseAmount(cost, currency);
    if (costMinor === undefined) return '请检查费用金额和小数位数。';
    if (stay && (!Number.isInteger(+stay) || +stay < 0 || +stay > 1440)) return '停留时长请填写 0–1440 的整数分钟。';
    if (walk && (!Number.isSafeInteger(+walk) || +walk < 0)) return '场馆步行距离请填写非负整数米数。';
    if (Boolean(arrival) !== Boolean(depart)) return '到达和离开时间请一起填写或一起清空。';
    if (arrival && arrival >= depart) return '离开时间要晚于到达时间。';
    if (Boolean(openingStart) !== Boolean(openingEnd)) return '开放时间请一起填写或一起清空。';
    if (openingStart && openingStart >= openingEnd) return '开放时间结束要晚于开始时间。';
    const start = localInstant(day.date, arrival, timeZone);
    const end = localInstant(day.date, depart, timeZone);
    if (arrival && (!start || !end)) return '所选时刻在行程时区内不存在。';
    const timing = start && end ? { arrival: start, depart: end } : null;
    const changes: PlanChange[] = [];
    if (targetDayId !== visit.dayId) {
      const next = timing && day.visitIds.findIndex(id => {
        const other = doc.core.visits.find(v => v.id === id)?.timing;
        return other && Date.parse(other.arrival) > Date.parse(timing.arrival);
      });
      changes.push({ kind: 'moveVisit', visitId: visit.id, targetDayId, atIndex: next != null && next >= 0 ? next : day.visitIds.length });
    }
    // Recompute wall time on the target date, including DST, in the same undoable batch as the move.
    changes.push({ kind: 'updateVisit', visitId: visit.id, title: title.trim(), mustVisit, timing,
      minimumStayMinutes: stay ? Number(stay) : null, costMinor, internalWalkMeters: walk ? Number(walk) : null,
      openingWindow: openingStart && openingEnd ? { start: openingStart, end: openingEnd } : null });
    return changes;
  }

  return <EditFormDialog id="edit-title" title="编辑地点安排" subtitle={doc.core.places.find(p => p.id === visit.placeId)?.name}
    submitLabel="保存" locked={locked} draft={draft()} onSave={onSave} onClose={onClose}>
    <div className="form-grid">
      <label className="wide-field">行程中显示的名称<Input data-initial-focus value={title} required onChange={e => setTitle(e.target.value)} /></label>
      <label className="wide-field">目标日期<select className="select-field" value={targetDayId} onChange={e => setTargetDayId(e.target.value)}>
        {doc.core.days.map((d, index) => <option value={d.id} key={d.id}>第 {index + 1} 天 · {d.date}</option>)}
      </select></label>
      <label>到达时间<Input type="time" value={arrival} onChange={e => setArrival(e.target.value)} /></label>
      <label>离开时间<Input type="time" value={depart} onChange={e => setDepart(e.target.value)} /></label>
      <label>停留时长（分钟）<Input type="number" min="0" max="1440" value={stay} onChange={e => setStay(e.target.value)} placeholder="未安排" /></label>
      <label>费用（{currencyUnit(currency)}）<Input type="number" min="0" step="any" value={cost} onChange={e => setCost(e.target.value)} placeholder="待核实" /></label>
      <label>场馆步行（米）<Input type="number" min="0" value={walk} onChange={e => setWalk(e.target.value)} placeholder="待核实" /></label>
      <label className="check-field"><input type="checkbox" checked={mustVisit} onChange={e => setMustVisit(e.target.checked)} />设为必去</label>
      <label>开放时间开始<Input type="time" value={openingStart} onChange={e => setOpeningStart(e.target.value)} /></label>
      <label>开放时间结束<Input type="time" value={openingEnd} onChange={e => setOpeningEnd(e.target.value)} /></label>
    </div>
    <BookingLinks doc={doc} visitId={visit.id} />
    <div className="edit-status">
      {locked
        ? <span className="protection-tag"><Lock aria-hidden="true" /><b>已锁</b></span>
        : <span className={`state-chip state-${placeFresh(source, dayDate) && !source?.estimated ? 'ok' : 'unknown'}`}>{placeFresh(source, dayDate) && !source?.estimated ? '已核' : '待核'}</span>}
      <span className="edit-status-note">{placeSourceLabel(source)} · {placeFreshness(source, dayDate)}</span>
    </div>
  </EditFormDialog>;
}

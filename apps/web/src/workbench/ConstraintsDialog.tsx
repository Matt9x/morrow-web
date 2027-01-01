import { useState } from 'react';
import { amountText, currencyUnit, parseAmount, type PlanChange, type TripDocument } from '@morrow/web-core';
import { Input } from '@/components/ui/input';
import { splitTokens } from '../trip-setup/draft';
import { EditFormDialog, type EditActions } from './EditFormDialog';

export function ConstraintsDialog({ doc, onClose, onSave }: EditActions & { doc: TripDocument }) {
  const { currency } = doc.core.trip;
  const [budget, setBudget] = useState(amountText(doc.request.totalBudgetMinor, currency));
  const [maxWalk, setMaxWalk] = useState(doc.request.maxWalkMeters?.toString() ?? '');
  const [transfers, setTransfers] = useState(doc.request.maxTransfers?.toString() ?? '');
  const [requiredPlaces, setRequiredPlaces] = useState(doc.request.mustVisit.join('，'));
  const [dailyStart, setDailyStart] = useState(doc.request.dailyStart);
  const [dailyEnd, setDailyEnd] = useState(doc.request.dailyEnd);
  const [people, setPeople] = useState(String(doc.request.people));

  function draft(): PlanChange[] | string {
    const totalBudgetMinor = parseAmount(budget, currency);
    if (totalBudgetMinor === undefined) return '请检查总预算金额和小数位数。';
    if (maxWalk && (!Number.isInteger(+maxWalk) || +maxWalk < 0 || +maxWalk > 200_000)) return '最多步行请填写 0–200000 的整数米数。';
    if (transfers && (!Number.isInteger(+transfers) || +transfers < 0 || +transfers > 50)) return '最多换乘次数请填写 0–50 的整数。';
    if (!Number.isInteger(+people) || +people < 1 || +people > 100) return '同行人数请填写 1–100 的整数。';
    if (!dailyStart || !dailyEnd || dailyStart >= dailyEnd) return '请填写每日开始和结束时间，结束时间要晚于开始时间。';
    return [{ kind: 'setConstraints', request: {
      maxWalkMeters: maxWalk ? Number(maxWalk) : null, totalBudgetMinor,
      maxTransfers: transfers ? Number(transfers) : null, mustVisit: splitTokens(requiredPlaces),
      dailyStart, dailyEnd, people: Number(people),
    } }];
  }

  return <EditFormDialog id="constraint-title" title="行程约束" submitLabel="保存约束" onClose={onClose} onSave={onSave} draft={draft()}>
    <div className="form-grid">
      <label>最多步行（米）<Input data-initial-focus type="number" min="0" max="200000" value={maxWalk} onChange={e => setMaxWalk(e.target.value)} /></label>
      <label>总预算（{currencyUnit(currency)}）<Input type="number" min="0" step="any" value={budget} onChange={e => setBudget(e.target.value)} /></label>
      <label>每日最多换乘次数<Input type="number" min="0" max="50" value={transfers} onChange={e => setTransfers(e.target.value)} /></label>
      <label>必去地点<Input value={requiredPlaces} onChange={e => setRequiredPlaces(e.target.value)} placeholder="用逗号分开；清空可取消整体要求" /></label>
      <label>同行人数<Input type="number" min="1" max="100" required value={people} onChange={e => setPeople(e.target.value)} /></label>
      <label>每日开始时间<Input type="time" required value={dailyStart} onChange={e => setDailyStart(e.target.value)} /></label>
      <label>每日结束时间<Input type="time" required value={dailyEnd} onChange={e => setDailyEnd(e.target.value)} /></label>
    </div>
  </EditFormDialog>;
}

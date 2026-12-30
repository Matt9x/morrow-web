import { useState } from 'react';
import { Check, X } from 'lucide-react';
import { amountText, currencyUnit, parseAmount } from '@morrow/web-core';
import type { PlanChange, TripDocument } from '@morrow/web-core';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeDialog } from '@/components/native-dialog';

export function ConstraintsDialog({ doc, onClose, onSave }: { doc: TripDocument; onClose: () => void; onSave: (changes: PlanChange[]) => void }) {
  return <NativeDialog labelledBy="constraint-title" className="compact-dialog" onClose={onClose}><header><div><h2 id="constraint-title">行程约束</h2></div><Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭"><X /></Button></header><ConstraintsForm doc={doc} onClose={onClose} onSave={onSave} /></NativeDialog>;
}

function ConstraintsForm({ doc, onClose, onSave }: { doc: TripDocument; onClose: () => void; onSave: (changes: PlanChange[]) => void }) {
  const [transfers, setTransfers] = useState(doc.request.maxTransfers?.toString() ?? '');
  const [requiredPlaces, setRequiredPlaces] = useState(doc.request.mustVisit.join('，'));
  const { currency } = doc.core.trip;
  const [budget, setBudget] = useState(amountText(doc.request.totalBudgetMinor, currency));
  const totalBudgetMinor = parseAmount(budget, currency);
  const [maxWalk, setMaxWalk] = useState(doc.request.maxWalkMeters?.toString() ?? ''); const [dailyStart, setDailyStart] = useState(doc.request.dailyStart); const [dailyEnd, setDailyEnd] = useState(doc.request.dailyEnd); const [people, setPeople] = useState(String(doc.request.people));
  return <><div className="form-grid">
      <label>最多步行（米）<Input data-initial-focus type="number" min="0" value={maxWalk} onChange={(e) => setMaxWalk(e.target.value)} /></label>
      <label>总预算（{currencyUnit(currency)}）<Input type="number" min="0" value={budget} onChange={(e) => setBudget(e.target.value)} />
        {totalBudgetMinor === undefined && <span role="alert">请检查金额和小数位数。</span>}</label>
      <label>每日最多换乘次数<Input type="number" min="0" value={transfers} onChange={(e) => setTransfers(e.target.value)} /></label>
      <label>必去地点<Input value={requiredPlaces} onChange={(e) => setRequiredPlaces(e.target.value)} placeholder="用逗号分开；清空可取消整体要求" /></label>
      <label>同行人数<Input type="number" min="1" max="100" value={people} onChange={(e) => setPeople(e.target.value)} /></label>
      <label>每日开始时间<Input type="time" value={dailyStart} onChange={(e) => setDailyStart(e.target.value)} /></label>
      <label>每日结束时间<Input type="time" value={dailyEnd} onChange={(e) => setDailyEnd(e.target.value)} /></label>
    </div><footer><Button variant="outline" onClick={onClose}>取消</Button><Button disabled={totalBudgetMinor === undefined} onClick={() => onSave([{ kind: 'setConstraints', request: { maxWalkMeters: maxWalk ? Number(maxWalk) : null, totalBudgetMinor, maxTransfers: transfers ? Number(transfers) : null, mustVisit: requiredPlaces.split(/[，,、\n]/).map(v=>v.trim()).filter(Boolean), dailyStart, dailyEnd, people: Number(people) } }])}><Check data-icon="inline-start" />保存约束</Button></footer></>;
}

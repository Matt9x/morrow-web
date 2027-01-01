import { useState, type FormEvent } from 'react';
import { ArrowUpRight, CalendarClock, MapPin, Train, X } from 'lucide-react';
import { amountText, currencyUnit, parseAmount, type PlanChange, type TripDocument } from '@morrow/web-core';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { NativeDialog } from '@/components/native-dialog';
import { buildBookingLinks } from './links';
import './booking.css';

type Category = 'lodging' | 'transit' | 'activity' | 'other';
type Props = { doc: TripDocument; visitId: string; onClose: () => void; onSave: (changes: PlanChange[]) => Promise<void> };

const categoryLabels: Record<Category, string> = { lodging: '住宿', transit: '交通', activity: '活动', other: '其他' };

export function BookingLinks({ doc, visitId }: { doc: TripDocument; visitId: string }) {
  const links = buildBookingLinks(doc, visitId);
  return <nav className="booking-links" aria-label="外部查询链接">
    {links.map(({ label, href }) => <a key={label} href={href} target="_blank" rel="noreferrer">
      {label}<ArrowUpRight aria-hidden="true" />
    </a>)}
  </nav>;
}

export default function BookingDialog({ doc, visitId, onClose, onSave }: Props) {
  const visit = doc.core.visits.find((item) => item.id === visitId);
  const place = visit && doc.core.places.find((item) => item.id === visit.placeId);
  const details = doc.visitDetails[visitId];
  const existing = details?.booking;
  const [category, setCategory] = useState<Category>(existing?.category ?? (details?.protection?.reason === 'transit' ? 'transit' : 'activity'));
  const { currency } = doc.core.trip;
  const unit = currencyUnit(currency);
  const [cost, setCost] = useState(amountText(details?.costMinor, currency));
  const [confirmedAt, setConfirmedAt] = useState(existing?.confirmedAt ?? '');
  const [trainCode, setTrainCode] = useState(existing?.trainCode ?? '');
  const [remark, setRemark] = useState(existing?.remark ?? '');
  const [error, setError] = useState('');

  const [saving, setSaving] = useState(false);
  if (!visit || !place) return null;
  const date = doc.core.days.find((day) => day.id === visit.dayId)?.date;
  const save = async (change: PlanChange) => {
    if (saving) return;
    setError(''); setSaving(true);
    try {
      await onSave([change]);
    } catch {
      setSaving(false); setError('保存失败，请检查行程版本和本机存储后重试。');
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const costMinor = parseAmount(cost, currency);
    if (costMinor === undefined) { setError(`请填写有效的非负金额（${unit}），检查小数位数。`); return; }
    if (confirmedAt && (!/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(confirmedAt) ||
      Number.isNaN(new Date(confirmedAt).getTime()))) { setError('请选择有效的确认日期和时间。'); return; }
    if (trainCode.length > 40 || remark.length > 1000) { setError('车次最多 40 个字符，备注最多 1000 个字符。'); return; }
    const reason = category === 'transit' ? 'transit' : 'booking';
    void save({ kind: 'updateVisit', visitId, costMinor, protection: { locked: true, reason },
      booking: { category, confirmedAt: confirmedAt || null, trainCode: trainCode.trim() || null, remark: remark.trim() || null } });
  };

  return <NativeDialog labelledBy="booking-title" className="booking-dialog" onClose={onClose} busy={saving}>
    <header className="booking-head">
      <div><p className="booking-eyebrow"><CalendarClock aria-hidden="true" /> 行程信息补全</p><h2 id="booking-title">{place.name}</h2><span>{doc.request.city} · {date ?? '日期待定'}</span></div>
      <Button variant="ghost" size="icon" aria-label="关闭" disabled={saving} onClick={onClose}><X /></Button>
    </header>
    <form className="booking-form" onSubmit={submit} noValidate inert={saving}>
      <div className="booking-kind" role="group" aria-label="安排类别">
        {(Object.keys(categoryLabels) as Category[]).map((key) => <button key={key} type="button" aria-pressed={category === key} onClick={() => setCategory(key)}>{categoryLabels[key]}</button>)}
      </div>
      <div className="booking-grid">
        <label>费用（{unit} / 人）<Input inputMode="decimal" value={cost} onChange={(event) => setCost(event.target.value)} placeholder="选填" aria-label={`费用（${unit}）`} /></label>
        <label>确认时间<Input type="datetime-local" value={confirmedAt} onChange={(event) => setConfirmedAt(event.target.value)} aria-label="确认时间" /></label>
        <label className="booking-wide">车次 / 交通编号<Input value={trainCode} maxLength={40} onChange={(event) => { setTrainCode(event.target.value); if (event.target.value && category === 'activity') setCategory('transit'); }} placeholder="如 G123，选填" /></label>
        <label className="booking-wide">私人备注<Textarea rows={3} maxLength={1000} value={remark} onChange={(event) => setRemark(event.target.value)} placeholder="如取票地点、入场须知" /></label>
      </div>
      <p className="booking-private"><MapPin aria-hidden="true" />确认时间、车次和备注不会写入导出文件，也不会发给模型。{existing && '清空预订信息后，费用和保护设置保持不变。'}</p>
      {error && <p className="booking-error" role="alert">{error}</p>}
      <section className="booking-search" aria-labelledby="booking-search-title">
        <div><h3 id="booking-search-title">查询地点与交通</h3><p><Train aria-hidden="true" /> 使用行程城市和日期生成链接</p></div>
        <BookingLinks doc={doc} visitId={visitId} />
      </section>
      <footer className="booking-actions">
        {existing && <Button type="button" className="booking-clear" variant="destructive" disabled={saving}
          onClick={() => void save({ kind: 'updateVisit', visitId, booking: null })}>清空预订信息</Button>}
        <Button type="button" variant="outline" disabled={saving} onClick={onClose}>取消</Button>
        <Button type="submit" disabled={saving}>保存并保护安排</Button>
      </footer>
    </form>
  </NativeDialog>;
}

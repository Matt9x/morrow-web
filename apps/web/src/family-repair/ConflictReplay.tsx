import { useEffect, useRef, useState } from 'react';
import { applyProposal, canRepairConflict, isLocked, type PlanProposal, type TripDocument, type ValidationResult } from '@morrow/web-core';
import { Button } from '../components/ui/button';
import { assessRepair, type Alternative } from './assess';
import { sampleOptions } from './sample';
import './repair.css';

type Props = { document: TripDocument; onConfirm: (proposal: PlanProposal) => Promise<void>; onClose: () => void };
type Check = { option: Alternative; proposal: PlanProposal; validation: ValidationResult; details: string[] };

function inspect(doc: TripDocument, targetId: string, option: Alternative): Check {
  const now = new Date().toISOString();
  const review = assessRepair(doc, { targetId, occasion: 'rain', remainingWalk: null }, option, now);
  // Start with an ungraded proposal. The shared validator independently checks the
  // same replacement and route changes that explicit confirmation would submit.
  const proposal = { ...review.proposal, validation: { status: 'DRAFT' as const, findings: [] } };
  const result = applyProposal(doc, proposal, now);
  const validation: ValidationResult = result.ok ? result.validation : { status: 'CONFLICT', findings: result.findings };
  const details = [...review.notes, ...review.proposal.validation.findings
    .filter(finding => finding.code === 'CONNECTION_LATE').map(finding => finding.message)];
  return { option, validation, details, proposal: { ...proposal, validation } };
}

export default function ConflictReplay({ document: doc, onConfirm, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const [first, setFirst] = useState<Check | null>(null);
  const [alternative, setAlternative] = useState<Alternative | null>(null);
  const [final, setFinal] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => { el?.close(); };
  }, []);
  const target = doc.core.visits.find(v => v.title === '户外公园');
  const options = target ? sampleOptions(doc, target.id, 'rain') : [];
  const far = options.find(o => o.id === 'family-far');
  const near = options.find(o => o.id === 'family-near');
  const protectedVisits = doc.core.visits.filter(v => isLocked(doc.visitDetails[v.id]?.protection));
  const canRetry = first && canRepairConflict(first.validation);
  const confirm = async () => {
    if (!final || final.validation.status === 'CONFLICT' || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try { await onConfirm(final.proposal); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败，请重新打开行程核验。'); }
    finally { inFlight.current = false; setBusy(false); }
  };
  return <dialog ref={dialog} className="setup-dialog family-repair conflict-replay" aria-labelledby="replay-title"
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <header><div><span className="replay-label">离线回放 · 合成资料</span><h2 id="replay-title">雨天改程，保住返程</h2></div>
      <Button variant="ghost" onClick={onClose} disabled={busy}>关闭</Button></header>
    <p>苏州，周日 13:00。户外公园遇雨，16:30 的返程车已订，进站需预留 20 分钟。这段回放在浏览器本地读取示例路段，每一步都重新校验。</p>
    {(!target || !far || !near) ? <p role="alert">示例条件已变化，请从行程菜单重新打开一份回放。</p> : <>
      <ol className="replay-steps" aria-live="polite">
        <li><h3>首案 · {far.name}</h3><p>保留上午安排和午餐，改在下午看远处特展。按导览安排，最早 {far.depart} 离馆。</p>
          {!first && <Button onClick={() => setFirst(inspect(doc, target.id, far))}>核验首案</Button>}
          {first && <div className="replay-result rejected"><strong>{first.validation.status === 'CONFLICT' ? '首案被拒' : '首案校验已结束'}</strong>
            {first.details.map(line => <p key={line}>{line}</p>)}
            {first.validation.findings.filter(f => f.severity === 'FAIL').map((f,i) => <p key={i}>{f.message}</p>)}
          </div>}
        </li>
        {canRetry && <li><h3>补查替代路段</h3><p>只调整下午活动，核对离馆后到返程车站的交通。</p>
          {!alternative && <Button onClick={() => setAlternative(near)}>补查替代路段</Button>}
          {alternative && <dl className="replay-leg"><dt>示例交通记录</dt><dd>{alternative.name} → 返程车站</dd>
            <dt>离馆时刻</dt><dd>{alternative.depart}</dd><dt>交通时长</dt><dd>{alternative.outbound.minutes} 分钟</dd></dl>}
        </li>}
        {alternative && <li><h3>修正提案 · {alternative.name}</h3>
          {!final && <Button onClick={() => setFinal(inspect(doc, target.id, alternative))}>生成修正提案</Button>}
          {final && <div className="replay-result"><p>{final.proposal.summary}，只改这一项活动及其相邻路段。</p>
            {final.details.map(line => <p key={line}>{line}</p>)}
            <p>保留 {protectedVisits.length} 项已保护安排：{protectedVisits.map(v => v.title).join('、')}。</p>
            {final.validation.status === 'CONFLICT' ? <p role="alert">{final.validation.findings.map(f=>f.message).join(' ')}</p> :
              <><p>交通使用合成资料，保存后仍标为草案。</p><Button onClick={() => void confirm()} disabled={busy}>确认保存修正草案</Button></>}
          </div>}
        </li>}
      </ol>
      {first && !canRetry && <p role="status">首案未触发可修正的时间或交通冲突，保留原安排。</p>}
    </>}
    {error && <p role="alert">{error}</p>}
  </dialog>;
}

import { useEffect, useRef, useState } from 'react';
import { Activity, ArrowRight, Check, ChevronDown, Eye, Lock, Send, Square, X } from 'lucide-react';
import type { PlanProposal, TripDocument, ValidationFinding } from '@morrow/web-core';
import { BrandMark } from '../components/brand-mark';
import { Button } from '../components/ui/button';
import { Textarea } from '../components/ui/textarea';
import { shortcuts } from './suggestions';
import type { DiffLine, ReviewTarget } from './diff';
import { AgentTraceDialog, type TraceSource } from './TracePanel';

export type Turn = {
  question: string; reply: string; detail: string; status?: string;
  clarification?: { kind: 'choices' | 'question'; prompt: string; options: string[]; multi?: boolean };
};
type Props = {
  doc: TripDocument; day: TripDocument['core']['days'][number]; turns: Turn[];
  busy: boolean; routeBusy: boolean; prompt: string; setPrompt: (text: string) => void; onSend: (text: string) => void; onStop: () => void;
  proposal: PlanProposal | null; changes: DiffLine[]; previewing: boolean; status: string; trace: string[];
  protectedNames: string[]; conflicts: ValidationFinding[]; temporary: number;
  alternatives?: PlanProposal[];
  onSelectAlternative?: (proposal: PlanProposal) => void;
  onPreview: (mode: 'hover' | 'pin' | 'leave', dayId?: string, item?: ReviewTarget) => void; onUnlock: (id: string) => void;
  onApply: () => void; onDiscard: () => void;
  traceSource?: TraceSource;
};

export function Conversation({ doc, day, turns, busy, routeBusy, prompt, setPrompt, onSend, onStop, proposal, changes, previewing,
  protectedNames, conflicts, temporary, onPreview, onUnlock, onApply, onDiscard, trace, status, alternatives = [], onSelectAlternative, traceSource }: Props) {
  const [multiSelections, setMultiSelections] = useState<Record<string, string[]>>({});
  const [tracePanelOpen, setTracePanelOpen] = useState(false);
  const showTraceEntry = Boolean(traceSource && (traceSource.gatewayReady || traceSource.localRuns.length > 0));
  const toggleMulti = (promptText: string, option: string) => setMultiSelections(current => {
    const selected = current[promptText] ?? [];
    return { ...current, [promptText]: selected.includes(option) ? selected.filter(item => item !== option) : [...selected, option] };
  });
  const feed = useRef<HTMLDivElement>(null);
  const current = turns.at(-1);
  const validation = proposal?.validation;
  const conflict = Boolean(conflicts.length || validation?.status === 'CONFLICT');
  const findings = Array.from(new Set(validation?.findings.filter(f => f.severity !== 'FAIL').map(f => f.message)));
  const failures = validation?.findings.filter(f => f.severity === 'FAIL' &&
    !conflicts.some(c => c.entityId === f.entityId && c.code === f.code)) ?? [];
  const firstDay = changes.find(change => change.dayId)?.dayId;
  const target = conflicts[0] ?? failures[0] ?? (changes.length === 1 && changes[0]?.route ? changes[0] : 'proposal');
  const hoverCard = () => { if (matchMedia('(hover: hover)').matches) onPreview('hover', firstDay, target); };
  const inspect = (item: ReviewTarget, dayId = firstDay) => ({
    onMouseEnter: () => { if (matchMedia('(hover: hover)').matches) onPreview('hover', dayId, item); },
    onMouseLeave: hoverCard,
    onFocus: () => onPreview('hover', dayId, item),
    onBlur: () => onPreview('leave'),
    onClick: () => onPreview('pin', dayId, item),
  });
  const conflictButton = (finding: ValidationFinding) =>
    <button type="button" className="conflict-focus" {...inspect(finding)}>{finding.message}</button>;
  const renderChanges = (rows: DiffLine[]) => <ul className="changes">{rows.map((change, i) => <li key={i}>
    <button type="button" {...inspect(conflict ? target : change, change.dayId)}>
      <span className="change-kind">{change.label}</span>
      {change.before && <><span className="change-from">{change.before}</span><ArrowRight /></>}
      <strong>{change.after}</strong>
    </button>
  </li>)}</ul>;
  useEffect(() => {
    if (!feed.current) return;
    feed.current.scrollTop = feed.current.scrollHeight;
  }, [current, proposal?.id, busy]);

  return <section id="trip-assistant" className="chat-view" aria-label="向野助手">
    <h2 className="sr-only">向野助手</h2>
    <div className="chat-feed" ref={feed} role="log" aria-live="polite">
      {!turns.length && <div className="chat-welcome"><BrandMark />
        <h3>{day.visitIds.length ? '今天，想改哪一段？' : '从哪里开始逛？'}</h3>
        <p>{protectedNames.length ? '已锁定的 ' + protectedNames.length + ' 项会保留。' : '可以先锁住车票和预约。'}先看变化，再决定是否应用。</p>
      </div>}
      {turns.map((turn, index) => <div className="turn" key={index}>
        <div className="question">{turn.question}</div>
        <div className="answer">
          <BrandMark />
          <div><strong>向野</strong>
            <p>{turn.reply || (index === turns.length - 1 && busy ? status : '')}{index === turns.length - 1 && busy && <span className="stream-caret" />}</p>
            {turn.detail && <div className="execution">{turn.detail}{turn.status && <span> · {turn.status}</span>}</div>}
            {turn.clarification && turn.clarification.options.length > 0 && <div className="clarification-card" role="group" aria-label="澄清选项">
              <p className="clarification-prompt">{turn.clarification.prompt}</p>
              <div className="clarification-options">
                {turn.clarification.options.map(option => {
                  const selected = (multiSelections[turn.clarification!.prompt] ?? []).includes(option);
                  return <button type="button" key={option} disabled={busy || routeBusy || temporary > 0}
                    className={turn.clarification!.multi && selected ? 'choice-chip selected' : 'choice-chip'}
                    aria-pressed={turn.clarification!.multi ? selected : undefined}
                    onClick={() => { if (turn.clarification!.multi) toggleMulti(turn.clarification!.prompt, option); else onSend(option); }}>
                    {option}
                  </button>;
                })}
              </div>
              {turn.clarification.multi && <Button size="sm" variant="outline" disabled={busy || routeBusy || temporary > 0 || !(multiSelections[turn.clarification.prompt]?.length)}
                onClick={() => onSend((multiSelections[turn.clarification!.prompt] ?? []).join('、'))}>发送所选</Button>}
            </div>}
          </div>
        </div>
      </div>)}
      {busy && current?.reply && <p className="stream-status">{status}</p>}
      {trace.length > 0 && <details className="chat-trace"><summary>本次修正记录</summary><ol className="agent-trace">{trace.map((message,i) => <li key={i}>{message}</li>)}</ol></details>}
      {proposal && alternatives.length > 0 && onSelectAlternative && <div className="alternative-switcher" role="group" aria-label="对比备选方案">
        <span>对比方案</span>
        {alternatives.map((alt, index) => <Button key={alt.id} size="sm" variant="outline" disabled={busy} onClick={() => onSelectAlternative(alt)}>
          {alt.summary.length > 24 ? alt.summary.slice(0, 24) + '…' : alt.summary || `备选 ${index + 1}`}
        </Button>)}
      </div>}
      {proposal && <article className="proposal-review"
        onMouseEnter={hoverCard}
        onMouseLeave={() => onPreview('leave')}>
        <div className="proposal-titleline">
          <span className="proposal-version">变更提案　<span className="num">v{proposal.baseRevision}</span></span>
          <span className={'verdict ' + (conflict ? 'fail' : validation?.status === 'FEASIBLE' ? 'pass' : 'draft')}>
            {conflict ? '硬冲突 · 不可应用' : validation?.status === 'FEASIBLE' ? '可行' : '草案 · 待核实'}
          </span>
          <button className="discard" aria-label="保留原安排" title="保留原安排" disabled={busy} onClick={onDiscard}><X /></button>
        </div>
        <h3>{proposal.summary.length > 70 ? proposal.summary.slice(0, 70) + '…' : proposal.summary}</h3>
        {renderChanges(changes.slice(0, 3))}
        {changes.length > 3 && <details className="proposal-notes">
          <summary><ChevronDown />另有 {changes.length - 3} 项变动</summary>
          {renderChanges(changes.slice(3))}
        </details>}
        <div className={'protection-summary' + (conflicts.length ? ' has-conflict' : '')}>
          <Lock /><span>已保护 {protectedNames.length} 项{protectedNames.length > 0 && '（' + protectedNames.slice(0, 3).join('、') + (protectedNames.length > 3 ? '等' : '') + '）'} · {conflicts.length ? '本次改动 ' + conflicts.length + ' 项' : '本次未改动'}</span>
          {temporary > 0 && <span className="protection-temp">仅本次允许调整 {temporary} 项，原保护状态保留</span>}
        </div>
        {conflicts.length > 0 ? <div className="protection-conflicts" role="alert">
          <h4>触碰保护项的硬冲突</h4>
          {conflicts.map((finding, index) => <div key={index}>{conflictButton(finding)}
            {finding.entityId && !proposal.changes.some(c => (c.kind === 'removeVisit' || c.kind === 'replaceVisit') && c.visitId === finding.entityId) && <Button size="sm" variant="outline" disabled={busy} onClick={() => onUnlock(finding.entityId!)}>仅本次解锁该项并重算</Button>}
          </div>)}
          <Button size="sm" variant="outline" disabled={busy} onClick={onDiscard}>保留原保护项，放弃修改</Button>
        </div> : null}
        {failures.length > 0 && <ul className="proposal-conflicts">{failures.map((finding, i) =>
          <li key={i}>{conflictButton(finding)}</li>)}</ul>}
        {findings.length > 0 && <details className="proposal-notes">
          <summary><ChevronDown />查看待核实事项（{findings.length} 类）</summary>
          {findings.map(note => <p key={note}>{note}</p>)}
        </details>}
        <div className="proposal-actions">
          <Button variant="outline" size="sm" onClick={() => onPreview('pin', firstDay, target)} aria-pressed={previewing}><Eye />预览</Button>
          <Button size="sm" disabled={busy || routeBusy || conflict || proposal.baseRevision !== doc.revision || !changes.length}
            onClick={onApply}><Check />确认应用</Button>
        </div>
      </article>}
    </div>
    <div className="assistant-composer">
      {showTraceEntry && <div className="trace-entry-row">
        <Button type="button" size="sm" variant="ghost" className="trace-entry-button" aria-label="查看运行追踪"
          title="查看工具调用、耗时、首案拒因与 Token 用量（已脱敏）" onClick={() => setTracePanelOpen(true)}>
          <Activity data-icon="inline-start" />查看运行追踪
        </Button>
      </div>}
      <div className="quick-prompts">{shortcuts(doc, day).map(item =>
        <button type="button" disabled={busy || routeBusy || temporary > 0} key={item} onClick={() => onSend(item)}>{item}</button>)}</div>
      <div className="compose-field">
        <Textarea id="plan-prompt" aria-label="描述你想怎么安排" value={prompt} rows={2} maxLength={1800}
          onChange={e => setPrompt(e.target.value)} placeholder="告诉向野，想怎么调整这一天…"
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!busy && !temporary) onSend(prompt); } }} />
        {busy ? <Button size="icon" aria-label="停止" title="停止" onClick={onStop}><Square /></Button> :
          <Button disabled={routeBusy || !prompt.trim() || temporary > 0} size="icon" aria-label="生成调整建议" title="发送" onClick={() => onSend(prompt)}><Send /></Button>}
      </div>
    </div>
    {tracePanelOpen && traceSource && <AgentTraceDialog source={traceSource} onClose={() => setTracePanelOpen(false)} />}
  </section>;
}

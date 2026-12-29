import { useEffect, useMemo, useState } from 'react';
import { Activity, Clock3, RefreshCw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { NativeDialog } from '@/components/native-dialog';
import type { AgentRunListItem, NormalizedRunTrace } from './trace-format';
import './trace.css';

const TOOL_LABELS: Record<string, string> = {
  search_places: '地点搜索', search_nearby: '周边检索', get_route: '路线核对', get_weather: '天气查询',
  get_place_details: '场馆详情', compare_destinations: '跨城对比', evaluate_candidates: '候选评估',
  submit_plan: '提交方案校验', ask_clarification: '澄清提问',
};

const OUTCOME_LABELS: Record<string, string> = {
  proposal_ready: '已生成提案', needs_input: '需要补充信息', conflict: '存在冲突',
  incomplete: '未完成', cancelled: '已取消', unknown: '未知结果',
};

const statusText = (status: 'ok' | 'error' | 'rejected') => status === 'ok' ? '已完成' : status === 'rejected' ? '未通过校验' : '调用失败';
const outcomeLabel = (outcome: string) => outcome.startsWith('error:') ? `异常中止（${outcome.slice(6)}）` : OUTCOME_LABELS[outcome] ?? outcome;

export function TraceTimeline({ trace }: { trace: NormalizedRunTrace }) {
  return <div className="trace-timeline-root" data-testid="trace-timeline">
    <dl className="trace-metrics" aria-label="运行汇总指标">
      <div><dt>模型</dt><dd>{trace.model || '未记录'}</dd></div>
      <div><dt>结果</dt><dd>{outcomeLabel(trace.outcome)}</dd></div>
      <div><dt>总耗时</dt><dd className="num">{trace.durationMs !== null ? `${trace.durationMs} ms` : '未记录'}</dd></div>
      <div><dt>Token 用量</dt><dd className="num">{trace.tokenUsage
        ? `输入 ${trace.tokenUsage.promptTokens} · 输出 ${trace.tokenUsage.completionTokens}（共 ${trace.tokenUsage.totalTokens ?? trace.tokenUsage.promptTokens + trace.tokenUsage.completionTokens}）`
        : '未记录'}</dd></div>
      <div className="wide-field"><dt>估算费用</dt><dd>{trace.estimatedCostText ?? '未配置单价，不估算费用'}</dd></div>
    </dl>

    {trace.rejectionReasons.length > 0 && <section className="trace-rejection-box" aria-label="首案未通过校验原因">
      <h4>首案未通过校验的量化原因</h4>
      <ul>{trace.rejectionReasons.map((reason, i) => <li key={i}>{reason}</li>)}</ul>
    </section>}

    {trace.prompt && <details className="trace-extra"><summary>查看本次输入提示（已脱敏）</summary><p className="trace-text-block">{trace.prompt}</p></details>}
    {trace.statusMessages.length > 0 && <details className="trace-extra"><summary>阶段与修正过程记录（{trace.statusMessages.length} 条）</summary>
      <ol className="trace-status-list">{trace.statusMessages.map((message, i) => <li key={i}>{message}</li>)}</ol>
    </details>}

    <section aria-label="工具调用折叠时间线" className="trace-tool-section">
      <h4>工具调用时间线（{trace.toolCalls.length} 次）</h4>
      {trace.toolCalls.length === 0 && <p className="trace-empty">本次运行没有记录到工具调用。</p>}
      <ol className="trace-timeline">
        {trace.toolCalls.map((call, index) => <li key={call.id} className={`trace-step trace-step-${call.status}`}>
          <details open={call.status !== 'ok' || undefined}>
            <summary>
              <span className="trace-step-index num">#{index + 1}</span>
              <span className="trace-tool-title">{TOOL_LABELS[call.tool] ?? '工具调用'} <code>{call.tool}</code></span>
              <span className={`trace-status-chip is-${call.status}`}>{statusText(call.status)}</span>
              <span className="trace-duration num">{call.durationMs !== null ? `${call.durationMs} ms` : '耗时未记录'}</span>
            </summary>
            <div className="trace-step-body">
              <p className="trace-field-label">入参摘要</p>
              <p className="trace-json">{call.argsSummary}</p>
              <p className="trace-field-label">返回状态与摘要</p>
              <p className="trace-json">{call.resultSummary}</p>
              {call.errorText && <p className="trace-error-text">错误信息：{call.errorText}</p>}
              {call.rejectionReasons.length > 0 && <ul className="trace-inline-reasons" aria-label="该次校验未通过原因">
                {call.rejectionReasons.map((reason, i) => <li key={i}>{reason}</li>)}
              </ul>}
            </div>
          </details>
        </li>)}
      </ol>
    </section>
  </div>;
}

export type TraceSource = {
  gatewayReady: boolean;
  currentTripId?: string;
  localRuns: NormalizedRunTrace[];
  loadGatewayRuns: () => Promise<AgentRunListItem[]>;
  loadGatewayTrace: (runId: string) => Promise<NormalizedRunTrace>;
};

type Selection = { kind: 'local' | 'gateway'; id: string } | null;

export function filterGatewayRunsForTrip(runs: readonly AgentRunListItem[], currentTripId?: string): AgentRunListItem[] {
  if (!currentTripId) return [...runs];
  // Show current trip runs plus unattributed legacy runs (tripId: null); never surface another trip's runs.
  return runs.filter(item => item.tripId === currentTripId || item.tripId === null);
}

/** Initial selection picks the first run visible under currentTripId, never an unhighlighted run from another trip. */
export function initialTraceSelection(
  gatewayRuns: readonly AgentRunListItem[],
  localRuns: readonly NormalizedRunTrace[],
  currentTripId?: string,
): Selection {
  const visible = filterGatewayRunsForTrip(gatewayRuns, currentTripId);
  if (visible[0]) return { kind: 'gateway', id: visible[0].runId };
  const latestLocal = localRuns.at(-1);
  return latestLocal ? { kind: 'local', id: latestLocal.runId } : null;
}

export function AgentTraceDialog({ source, onClose }: { source: TraceSource; onClose: () => void }) {
  const localRuns = source.localRuns;
  const [gatewayRuns, setGatewayRuns] = useState<AgentRunListItem[]>([]);
  const [listBusy, setListBusy] = useState(false);
  const [listError, setListError] = useState('');
  const [selected, setSelected] = useState<Selection>(() =>
    !source.gatewayReady && localRuns.length ? { kind: 'local', id: localRuns.at(-1)!.runId } : null);
  const [gatewayTrace, setGatewayTrace] = useState<NormalizedRunTrace | null>(null);
  const [traceBusy, setTraceBusy] = useState(false);
  const [traceError, setTraceError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let alive = true;
    if (!source.gatewayReady) {
      setSelected(current => current ?? (localRuns.length ? { kind: 'local', id: localRuns.at(-1)!.runId } : null));
      return () => { alive = false; };
    }
    setListBusy(true); setListError('');
    source.loadGatewayRuns().then((items) => {
      if (!alive) return;
      setGatewayRuns(items);
      setSelected(current => current ?? initialTraceSelection(items, localRuns, source.currentTripId));
    }).catch((error: unknown) => {
      if (alive) setListError(error instanceof Error ? error.message : '运行记录加载失败。');
    }).finally(() => { if (alive) setListBusy(false); });
    return () => { alive = false; };
    // Load once on open / explicit refresh only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.gatewayReady, reloadTick]);

  useEffect(() => {
    if (selected) return;
    const latestLocal = localRuns.at(-1);
    if (latestLocal) setSelected({ kind: 'local', id: latestLocal.runId });
  }, [selected, localRuns]);

  useEffect(() => {
    if (!selected || selected.kind !== 'gateway') { setGatewayTrace(null); return; }
    let alive = true;
    setTraceBusy(true); setTraceError(''); setGatewayTrace(null);
    source.loadGatewayTrace(selected.id).then((trace) => {
      if (alive) setGatewayTrace(trace);
    }).catch((error: unknown) => {
      if (alive) setTraceError(error instanceof Error ? error.message : 'Trace 加载失败。');
    }).finally(() => { if (alive) setTraceBusy(false); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.kind, selected?.id, reloadTick]);

  const displayedLocal = selected?.kind === 'local' ? localRuns.find(item => item.runId === selected.id) ?? null : null;
  const displayedTrace = selected?.kind === 'local' ? displayedLocal : selected?.kind === 'gateway' ? gatewayTrace : null;
  const visibleGatewayRuns = useMemo(() => filterGatewayRunsForTrip(gatewayRuns, source.currentTripId), [gatewayRuns, source.currentTripId]);

  return <NativeDialog labelledBy="agent-trace-title" className="agent-trace-dialog" onClose={onClose}>
    <header className="trace-dialog-head">
      <div>
        <span className="sync-kicker">AGENT RUN TRACE</span>
        <h2 id="agent-trace-title"><Activity />运行追踪</h2>
        <p>展示工具调用、耗时与首案拒因；密钥、Cookie 与私人字段已脱敏。</p>
      </div>
      <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="关闭运行追踪"><X /></Button>
    </header>
    <div className="trace-dialog-body">
      <div className="trace-toolbar">
        <Button type="button" size="sm" variant="outline" disabled={listBusy || !source.gatewayReady}
          onClick={() => setReloadTick(t => t + 1)} aria-label="刷新运行记录">
          <RefreshCw data-icon="inline-start" />{listBusy ? '刷新中…' : '刷新运行记录'}
        </Button>
      </div>

      {localRuns.length > 0 && <section className="trace-run-group" aria-label="浏览器直连运行记录">
        <h3>本次会话 · 浏览器直连（内存）</h3>
        <div className="trace-run-chips">
          {localRuns.map((item, index) => <Button key={item.runId} type="button" size="sm"
            variant={selected?.kind === 'local' && selected.id === item.runId ? 'default' : 'outline'}
            aria-pressed={selected?.kind === 'local' && selected.id === item.runId}
            onClick={() => setSelected({ kind: 'local', id: item.runId })}>
            {`直连 #${index + 1} · ${item.durationMs} ms`}
          </Button>)}
        </div>
      </section>}

      {source.gatewayReady && <section className="trace-run-group" aria-label="本机网关运行记录">
        <h3>本机网关 · 最近运行</h3>
        {listError && <p className="trace-error-text" role="status">{listError}</p>}
        {!listBusy && !listError && visibleGatewayRuns.length === 0 && <p className="trace-empty">{source.currentTripId ? '当前行程在网关上还没有已保存的运行记录（可点「刷新运行记录」重新查询）。' : '网关上还没有已保存的运行记录。'}</p>}
        {visibleGatewayRuns.length > 0 && <ol className="trace-run-list">
          {visibleGatewayRuns.map(item => <li key={item.runId}>
            <button type="button" aria-pressed={selected?.kind === 'gateway' && selected.id === item.runId}
              className={selected?.kind === 'gateway' && selected.id === item.runId ? 'trace-run-item is-active' : 'trace-run-item'}
              onClick={() => setSelected({ kind: 'gateway', id: item.runId })}>
              <strong>{item.startedAt ? new Date(item.startedAt).toLocaleString('zh-CN', { hour12: false }) : item.runId}</strong>
              <span><Clock3 />{item.durationMs} ms · {outcomeLabel(item.outcome)}</span>
            </button>
          </li>)}
        </ol>}
      </section>}

      {!source.gatewayReady && localRuns.length === 0 && <p className="trace-empty">当前会话暂无可查看的运行追踪。完成一次在线规划后即可在此查看。</p>}
      {traceBusy && <p className="trace-empty" role="status">正在加载所选运行的 Trace…</p>}
      {traceError && <p className="trace-error-text" role="status">{traceError}</p>}
      {displayedTrace && !traceBusy && <TraceTimeline trace={displayedTrace} />}
    </div>
  </NativeDialog>;
}

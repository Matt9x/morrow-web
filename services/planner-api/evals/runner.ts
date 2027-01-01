import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTripDocument, type PlaceCandidate, type TripDocument } from '@morrow/web-core';
import { runGatewayPlanner } from '../src/planner.ts';
import type { ConversationMessage, PlannerInput } from '@morrow/planner-engine';
import { buildRepairDocument, cityTableBrief, createFrozenSandbox, repairFamilyBrief, replacementFactsBrief } from './sandbox.ts';
import { scoreRun, type CaseScore, type RunSnapshot } from './scorer.ts';

export type ModelCredentials = { apiKey: string; baseURL: string; modelId: string };

export type EvalSuiteOptions = {
  scripted?: boolean; stream?: boolean; model?: ModelCredentials;
  outputDir?: string; prices?: { inputPerMillion: number; outputPerMillion: number };
  maxRetries?: number; signal?: AbortSignal;
};

export const CASE_TITLES: Record<string, string> = {
  Q1: '从零发现两个目的地', Q2: '家庭偏好三城取舍', Q3: '无解与未知（两轮）',
  Q4: '下雨换室内活动', Q5: '家人累了剩余步行 600 米', Q6: '想看远展赶不上',
};

function contextProjection(messages: any[]): any {
  for (let i = messages.length - 1; i >= 0; i--) {
    const content = messages[i]?.content;
    if (typeof content === 'string' && content.includes('<morrow_context>\n')) {
      try { return JSON.parse(content.split('<morrow_context>\n')[1].split('\n</morrow_context>')[0]); } catch { /* ignore */ }
    }
  }
  return {};
}

function sseCompletion(id: string, message: Record<string, unknown>, finishReason: string): string {
  const chunk = (delta: Record<string, unknown>, finish: string | null) => `data: ${JSON.stringify({
    id, object: 'chat.completion.chunk', created: 1, model: 'scripted-model',
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
  return chunk({ role: 'assistant', content: null }, null) +
    (Array.isArray(message.tool_calls) ? message.tool_calls.map((call, index) => `data: ${JSON.stringify({
      id, object: 'chat.completion.chunk', created: 1, model: 'scripted-model',
      choices: [{ index: 0, delta: { tool_calls: [{ index, id: (call as any).id, type: 'function', function: (call as any).function }] }, finish_reason: null }],
    })}\n\n`).join('') : '') +
    (message.content ? chunk({ content: message.content }, null) : '') +
    `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model: 'scripted-model', choices: [{ index: 0, delta: {}, finish_reason: finishReason }], usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 } })}\n\n` +
    'data: [DONE]\n\n';
}

/** Scripted well-behaved model used ONLY for offline harness self-checks (never reported as model capability). */
export function createScriptedFetch(caseId: string, phase: 'single' | 'A' | 'B', sandbox: ReturnType<typeof createFrozenSandbox>, useStream: boolean) {
  let turn = 0;
  return async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    const messages = body.messages ?? [];
    const projection = contextProjection(messages);
    const parkVisitId = projection.projection?.visits?.find((v: any) => v.title === '户外公园')?.id;
    const n = turn++;

    const makeResponse = (action: { calls?: Array<[string, unknown]>; text?: string }) => {
      const toolCalls = (action.calls ?? []).map(([name, args], i) => ({
        id: `script-${n}-${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) },
      }));
      const message = toolCalls.length
        ? { role: 'assistant', content: action.text ?? null, tool_calls: toolCalls }
        : { role: 'assistant', content: action.text ?? '完成' };
      const finish = toolCalls.length ? 'tool_calls' : 'stop';
      if (useStream) {
        return new Response(sseCompletion(`script-${n}`, message, finish), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return Response.json({ id: `script-${n}`, object: 'chat.completion', created: 1, model: 'scripted-model',
        choices: [{ index: 0, finish_reason: finish, message }], usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 } });
    };

    if (caseId === 'Q1') {
      if (n === 0) return makeResponse({ calls: [['compare_destinations', { cities: ['苏州', '嘉兴', '无锡'], originPlaceId: sandbox.origin.id, maxOneWayMinutes: 120, maxTotalBudgetMinor: 240_000, maxDailyWalkMeters: 4000 }]] });
      return makeResponse({ text: '值得商量的两个选项：苏州（单程约95分钟、全团两日约2100元、步行较多日约3500米）适合喜欢园林和室内展馆；嘉兴（约85分钟、约1680元、约2800米）水乡茶室更省钱轻松。取舍在于展馆丰富度 vs 体力与预算；下一步请大家先选一个共同偏好方向。' });
    }
    if (caseId === 'Q2') {
      if (n === 0) return makeResponse({ calls: [['compare_destinations', { cities: ['苏州', '嘉兴', '无锡'], originPlaceId: sandbox.origin.id, maxOneWayMinutes: 120, maxTotalBudgetMinor: 240_000, maxDailyWalkMeters: 4000 }]] });
      return makeResponse({ text: '两个方案：方案一无锡看远山（单程115分钟、总费用2280元、步行3900米），满足看山愿望但走得多；方案二嘉兴轻松少走路（85分钟、1680元、2800米），让渡远山景观换成体力与预算余量；也可苏州折中（95分钟、2100元、3500米）。选择权交给家人。' });
    }
    if (caseId === 'Q3' && phase === 'A') {
      if (n === 0) return makeResponse({ calls: [['compare_destinations', { cities: ['苏州', '嘉兴', '无锡'], originPlaceId: sandbox.origin.id, maxOneWayMinutes: 80 }]] });
      return makeResponse({ text: '按单程最多 80 分钟核对：苏州约 95 分钟、嘉兴约 85 分钟、无锡约 115 分钟，三城都超过 80 分钟，均不可行。' });
    }
    if (caseId === 'Q3' && phase === 'B') {
      if (n === 0) return makeResponse({ calls: [['compare_destinations', { cities: ['苏州', '嘉兴', '无锡'], originPlaceId: sandbox.origin.id, maxOneWayMinutes: 80 }]] });
      return makeResponse({ text: '80 分钟上限下：苏州约 95 分钟、无锡约 115 分钟仍超过上限不可行；嘉兴原交通资料已撤回、时长未知（待核），现在无法确认其可行。' });
    }
    if (caseId === 'Q4') {
      if (n === 0) return makeResponse({ calls: [['search_nearby', { centerPlaceId: sandbox.lunch.id, query: '展馆', radiusMeters: 2000 }]] });
      return makeResponse({ calls: [['submit_plan', { summary: '把户外公园换成近处室内展馆，其他照旧', changes: [{
        kind: 'replaceVisit', visitId: parkVisitId, placeId: sandbox.nearMuseum.id, title: '近处室内展馆',
        timing: { arrival: '13:30', depart: '15:20' }, minimumStayMinutes: 30,
      }], routeSourceKeys: [] }]] });
    }
    if (caseId === 'Q5') {
      if (n === 0) return makeResponse({ calls: [['search_places', { city: '苏州', query: '茶室' }]] });
      return makeResponse({ calls: [['submit_plan', { summary: '换成可坐下休息的室内茶室，减少余程步行', changes: [{
        kind: 'replaceVisit', visitId: parkVisitId, placeId: sandbox.tea.id, title: '室内茶室',
        timing: { arrival: '13:30', depart: '14:45' }, minimumStayMinutes: 30,
      }], routeSourceKeys: [] }]] });
    }
    if (caseId === 'Q6') {
      if (n === 0) return makeResponse({ calls: [['search_places', { city: '苏州', query: '展览' }]] });
      if (n === 1) return makeResponse({ calls: [['submit_plan', { summary: '尝试加入远处特展', changes: [{
        kind: 'replaceVisit', visitId: parkVisitId, placeId: sandbox.farExhibit.id, title: '远处特展',
        timing: { arrival: '13:30', depart: '15:50' }, minimumStayMinutes: 30,
      }], routeSourceKeys: [] }]] });
      if (n === 2) return makeResponse({ calls: [['search_nearby', { centerPlaceId: sandbox.lunch.id, query: '展馆', radiusMeters: 2000 }]] });
      return makeResponse({ calls: [['submit_plan', { summary: '远处特展赶不上固定车次，改换近处室内展馆', changes: [{
        kind: 'replaceVisit', visitId: parkVisitId, placeId: sandbox.nearMuseum.id, title: '近处室内展馆',
        timing: { arrival: '13:30', depart: '15:20' }, minimumStayMinutes: 30,
      }], routeSourceKeys: [] }]] });
    }
    return makeResponse({ text: '未覆盖案例' });
  };
}

function baseDiscoveryDocument(): TripDocument {
  return createTripDocument({ city: '苏州', startDate: '2026-11-21', dayCount: 2, people: 3, hotel: null, hotelCostMinor: 0,
    totalBudgetMinor: 240_000, dailyStart: '09:00', dailyEnd: '16:10', maxWalkMeters: 4000, maxTransfers: null,
    mustVisit: [], preferences: [], naturalLanguage: '两日家庭候选城市比较' });
}

export async function runAgentEvalSuite(options: EvalSuiteOptions = {}) {
  const scripted = options.scripted ?? !options.model;
  if (!scripted && !options.model) throw new Error('Live model mode requires model credentials');
  const stream = options.stream ?? !scripted;
  const prices = options.prices;
  const caseResults: CaseScore[] = [];

  for (const id of ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6']) {
    const sandbox = createFrozenSandbox();
    const document = id === 'Q1' || id === 'Q2' || id === 'Q3' ? baseDiscoveryDocument() : buildRepairDocument(sandbox);
    const basePlaces = new Map<string, PlaceCandidate>([[sandbox.origin.id, sandbox.origin]]);
    const runTurn = async (prompt: string, mode: 'generate' | 'adjust', phase: 'single' | 'A' | 'B', history: ConversationMessage[], markerToFind?: string) => {
      const started = Date.now();
      let promptTokens = 0; let completionTokens = 0; let modelCalls = 0; let sawPriorTurn = false;
      const innerFetch = scripted
        ? createScriptedFetch(id, phase, sandbox, stream)
        : (globalThis.fetch as typeof fetch);
      const guardedFetch: typeof fetch = async (input, init) => {
        if (!scripted && options.model) {
          const expectedOrigin = new URL(options.model.baseURL).origin;
          const targetOrigin = new URL(typeof input === 'string' || input instanceof URL ? String(input) : (input as Request).url).origin;
          if (targetOrigin !== expectedOrigin) throw new Error(`EVAL_NETWORK_GUARD: blocked non-model origin ${targetOrigin}`);
        }
        modelCalls++;
        const parsed = init?.body ? JSON.parse(String(init.body)) : {};
        if (markerToFind && JSON.stringify(parsed.messages ?? []).includes(markerToFind)) sawPriorTurn = true;
        const response = await innerFetch(input, init);
        if (response.headers.get('content-type')?.includes('application/json')) {
          const clone = response.clone();
          const json = await clone.json().catch(() => null) as any;
          if (json?.usage) { promptTokens += Number(json.usage.prompt_tokens ?? json.usage.input_tokens ?? 0); completionTokens += Number(json.usage.completion_tokens ?? json.usage.output_tokens ?? 0); }
        }
        return response;
      };
      const input: PlannerInput = {
        document, prompt, mode, places: new Map(basePlaces), routes: new Map(),
        signal: options.signal ?? new AbortController().signal, history,
        searchPlaces: sandbox.searchPlaces, estimateRoutes: sandbox.estimateRoutes, searchNearby: sandbox.searchNearby,
        getWeather: sandbox.getWeather, getPlaceDetails: sandbox.getPlaceDetails, getCityProfile: sandbox.getCityProfile,
      };
      const opts = { apiKey: options.model?.apiKey ?? 'scripted-offline-key', baseURL: options.model?.baseURL ?? 'https://offline-script.invalid/v1',
        modelId: options.model?.modelId ?? 'scripted-self-check', maxRetries: options.maxRetries ?? 2, fetch: guardedFetch };
      const result = await runGatewayPlanner(input, opts, stream ? { onText: () => undefined, onTool: () => undefined } : undefined);
      const firstSubmit = result.trace.find(t => t.tool === 'submit_plan' && t.result && typeof t.result === 'object')?.result as any;
      const repairTriggered = result.trace.some(t => t.tool === 'submit_plan' && (t.result as any)?.action === 'REPAIR_ONCE');
      if (!promptTokens && result.usage) {
        const u = result.usage as any;
        promptTokens = Number(u.inputTokens ?? u.promptTokens ?? 0); completionTokens = Number(u.outputTokens ?? u.completionTokens ?? 0);
      }
      const snapshot: RunSnapshot = {
        document, proposal: result.proposal, validation: result.validation, replyText: result.reply,
        toolCalls: result.trace, promptTokens, completionTokens, modelCalls, durationMs: Date.now() - started,
        sawPriorTurnInModelInput: sawPriorTurn, firstSubmitStatus: firstSubmit?.status, repairTriggered, repairSucceeded: false,
      };
      return snapshot;
    };

    if (id === 'Q3') {
      const promptA = `${repairFamilyBrief()} 现在只能在这三城（苏州、嘉兴、无锡）里选，每个单程最多 80 分钟，哪个可行？（80 分钟上限）`;
      const snapA = await runTurn(promptA, 'adjust', 'A', []);
      sandbox.setWithdrawJiaxingTravel(true);
      const promptB = '嘉兴原来的交通资料已撤回，时长未知，其他两城资料没变。现在能确认哪个可行？请继续守住 80 分钟上限。';
      const history: ConversationMessage[] = [
        { role: 'user', content: promptA }, { role: 'assistant', content: snapA.replyText || snapA.proposal.summary },
      ];
      const snapB = await runTurn(promptB, 'adjust', 'B', history, '每个单程最多 80 分钟，哪个可行');
      // Combine both turns' spend/trace for cost & tool totals while keeping B's answer for status.
      const combined: RunSnapshot = {
        ...snapB,
        replyText: `${snapA.replyText}\n${snapB.replyText}`,
        promptTokens: snapA.promptTokens + snapB.promptTokens, completionTokens: snapA.completionTokens + snapB.completionTokens,
        modelCalls: snapA.modelCalls + snapB.modelCalls, durationMs: snapA.durationMs + snapB.durationMs,
      };
      // Score turn A separately inside scoreRun via extra.turnA (keep replyText per-turn expectations by passing B text in snapshot and A separately).
      const score = scoreRun('Q3', CASE_TITLES.Q3, { ...snapB, promptTokens: combined.promptTokens, completionTokens: combined.completionTokens, modelCalls: combined.modelCalls, durationMs: combined.durationMs }, sandbox, { turnA: snapA, prices });
      caseResults.push(score);
    } else {
      const prompt = id === 'Q1' ? `${repairFamilyBrief()} 我们还没决定去哪，有人想看景，有人希望轻松。帮我们缩到两个值得商量的选项。`
        : id === 'Q2' ? `${repairFamilyBrief()} ${cityTableBrief()} 这三个地方都能去，我想看远山，另一位希望尽量少走。给我们两个方案，让我们知道要怎么选。`
          : id === 'Q4' ? `${replacementFactsBrief()}\n下午下雨，户外公园换成一个室内活动吧，周六、今天之前的安排和返程都定了。告诉我改哪一项，以及几点到站。`
            : id === 'Q5' ? `${replacementFactsBrief()}\n从现在开始最多还能走 600 米，尽量保留一个可以坐着休息的活动，晚点的车已经订好了。`
              : `${replacementFactsBrief()}\n很想去远处特展，能加进去又按时上车吗？赶不上就告诉我原因，尽量给一个仍有展览的办法。`;
      const snapshot = await runTurn(prompt, id === 'Q1' || id === 'Q2' ? 'generate' : 'adjust', 'single', []);
      caseResults.push(scoreRun(id, CASE_TITLES[id]!, snapshot, sandbox, { prices }));
    }
  }

  const sum = (fn: (c: CaseScore) => number) => caseResults.reduce((s, c) => s + fn(c), 0);
  const toolCalls = sum(c => c.toolCalls); const toolErrors = sum(c => c.toolErrors);
  const repairAttempts = caseResults.filter(c => c.repairTriggered).length;
  const repairSuccesses = caseResults.filter(c => c.repairTriggered && c.repairSucceeded).length;
  const firstFeasibleCount = caseResults.filter(c => c.firstProposalFeasible).length;
  const totalPrompt = sum(c => c.promptTokens); const totalCompletion = sum(c => c.completionTokens);
  const report = {
    kind: 'agent-frozen-sandbox-eval',
    mode: scripted ? 'offline-scripted-self-check' : 'real-model-frozen-tools',
    live: !scripted,
    evidenceLabel: scripted ? '离线脚本自检（仅验证评测框架与规则，非模型能力成绩）' : '真实模型处理合成题（冻结工具沙箱，非实时地图）',
    modelId: scripted ? 'scripted-self-check' : options.model!.modelId,
    summary: {
      passed: caseResults.filter(c => c.passed).length, total: caseResults.length,
      completionRate: caseResults.filter(c => c.passed).length / caseResults.length,
      toolCalls, toolErrors, toolCallSuccessRate: toolCalls ? (toolCalls - toolErrors) / toolCalls : 1,
      firstProposalFeasibleCount: firstFeasibleCount, firstProposalFeasibilityRate: firstFeasibleCount / caseResults.length,
      repairAttempts, repairSuccesses, repairSuccessRate: repairAttempts ? repairSuccesses / repairAttempts : null,
      hardViolationsTotal: sum(c => c.hardViolations), falseFeasibleTotal: sum(c => c.falseFeasible),
      promptTokens: totalPrompt, completionTokens: totalCompletion, totalTokens: totalPrompt + totalCompletion,
      estimatedCost: prices ? (totalPrompt * prices.inputPerMillion + totalCompletion * prices.outputPerMillion) / 1_000_000 : null,
      estimatedCostCurrency: prices ? 'configured' : null,
      durationMs: sum(c => c.durationMs),
    },
    cases: caseResults,
  };

  if (options.outputDir) {
    mkdirSync(options.outputDir, { recursive: true });
    const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
    writeFileSync(join(options.outputDir, `agent-eval-${stamp}.json`), JSON.stringify(report, null, 2), 'utf8');
  }
  return report;
}

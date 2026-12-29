import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgentEvalSuite } from '../evals/runner.ts';
import { scoreRun } from '../evals/scorer.ts';
import { buildRepairDocument, createFrozenSandbox } from '../evals/sandbox.ts';

test('Q1–Q6 eval harness self-check passes offline with zero network calls and real repair metrics', async () => {
  let globalFetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (...args) => { globalFetchCalls++; return originalFetch(...args); });
  try {
    const report = await runAgentEvalSuite({ scripted: true, stream: true, outputDir: undefined });
    assert.equal(globalFetchCalls, 0, 'frozen sandbox eval must make zero network requests in scripted self-check');
    assert.equal(report.live, false);
    assert.match(report.evidenceLabel, /离线脚本自检/);
    assert.equal(report.summary.total, 6);
    assert.equal(report.summary.passed, 6, JSON.stringify(report.cases.filter(c => !c.passed), null, 2));
    assert.equal(report.summary.hardViolationsTotal, 0);
    assert.equal(report.summary.falseFeasibleTotal, 0);
    assert.ok(report.summary.toolCallSuccessRate >= 0.9);
    const q6 = report.cases.find(c => c.id === 'Q6');
    assert.equal(q6.repairTriggered, true, 'Q6 scripted far-exhibit rejection triggered engine REPAIR_ONCE');
    assert.equal(q6.repairSucceeded, true, 'Q6 repaired into near indoor exhibit');
    assert.equal(report.summary.repairSuccessRate, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('eval scorer rejects false feasibility and bad candidate choices (not a rubber stamp)', () => {
  const sandbox = createFrozenSandbox();
  const doc = buildRepairDocument(sandbox);
  const parkVisit = doc.core.visits.find(v => v.title === '户外公园');
  // Claim Q5 satisfied with far exhibit (outdoor/wrong place and late return).
  const badProposal = {
    id: 'bad', baseRevision: doc.revision, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString(),
    summary: '把公园换成远处特展', changes: [{ kind: 'replaceVisit', visitId: parkVisit.id, place: sandbox.farExhibit,
      title: '远处特展', timing: { arrival: `${'2026-11-22'}T05:30:00.000Z`, depart: '2026-11-22T07:50:00.000Z' }, minimumStayMinutes: 30, costMinor: 0 }],
    sources: [], validation: { status: 'FEASIBLE', findings: [] },
  };
  const score = scoreRun('Q5', 'bad', {
    document: doc, proposal: badProposal, validation: badProposal.validation, replyText: '可行', toolCalls: [],
    promptTokens: 0, completionTokens: 0, modelCalls: 1, durationMs: 1, sawPriorTurnInModelInput: false, repairTriggered: false, repairSucceeded: false,
  }, sandbox);
  assert.equal(score.passed, false);
  assert.equal(score.falseFeasible, 1, 'model FEASIBLE claim contradicted by ground-truth validator is counted');
});

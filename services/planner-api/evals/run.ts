import { DEFAULT_MODEL_ID } from '@morrow/planner-engine';
import { loadConfig } from '../src/app.ts';
import { runAgentEvalSuite } from './runner.ts';

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outputDir = outIdx >= 0 ? args[outIdx + 1] : (process.env.MORROW_EVAL_OUT ?? 'eval-results');

const live = process.env.MORROW_EVAL_MODEL === '1' || process.env.EVAL_LIVE === '1';
const cfg = loadConfig();
const priceIn = process.env.MODEL_INPUT_PRICE_PER_MILLION ? Number(process.env.MODEL_INPUT_PRICE_PER_MILLION) : undefined;
const priceOut = process.env.MODEL_OUTPUT_PRICE_PER_MILLION ? Number(process.env.MODEL_OUTPUT_PRICE_PER_MILLION) : undefined;

if (live && (!cfg.modelApiKey || !cfg.modelBaseUrl)) {
  console.error('Live model eval requires MORROW_MODEL_API_KEY and MORROW_MODEL_BASE_URL (and MORROW_MODEL_ID). Map tools stay frozen; LIVE_ENABLED is not needed.');
  process.exit(2);
}

const report = await runAgentEvalSuite({
  scripted: !live,
  stream: live ? process.env.MORROW_EVAL_STREAM !== 'false' : false,
  ...(live ? { model: { apiKey: cfg.modelApiKey!, baseURL: cfg.modelBaseUrl!, modelId: cfg.modelId || DEFAULT_MODEL_ID } } : {}),
  ...(priceIn !== undefined && priceOut !== undefined ? { prices: { inputPerMillion: priceIn, outputPerMillion: priceOut } } : {}),
  outputDir,
});

console.log(JSON.stringify({ mode: report.mode, evidenceLabel: report.evidenceLabel, modelId: report.modelId, summary: report.summary, cases: report.cases.map(c => ({ id: c.id, passed: c.passed, reason: c.reason })) }, null, 2));

if (scriptedShouldFail(report.summary.passed !== report.summary.total, live)) process.exitCode = 1;

function scriptedShouldFail(notAllPassed: boolean, isLive: boolean): boolean {
  if (!isLive) return notAllPassed; // CI offline self-check must always pass.
  return process.env.MORROW_EVAL_STRICT === '1' && notAllPassed;
}

import { factKey } from './route-query.ts';
import { runPlanner, type PlannerInput, type PlannerOptions, type PlannerStream, type PlannerResult } from './planner-engine.ts';

export type { PlannerInput, PlannerOptions, PlannerStream, PlannerResult, ConversationMessage } from './planner-engine.ts';

export function runAgnesPlanner(input: PlannerInput, options: PlannerOptions, stream?: PlannerStream): Promise<PlannerResult> {
  return runPlanner(input, options, factKey, stream);
}

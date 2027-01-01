import { factKey } from './route-query.ts';
import { runPlanner, type PlannerInput, type PlannerOptions, type PlannerStream, type PlannerResult } from '@morrow/planner-engine';

export type { PlannerInput, PlannerOptions, PlannerStream, PlannerResult, ConversationMessage } from '@morrow/planner-engine';

export function runGatewayPlanner(input: PlannerInput, options: PlannerOptions, stream?: PlannerStream): Promise<PlannerResult> {
  return runPlanner(input, options, factKey, stream);
}

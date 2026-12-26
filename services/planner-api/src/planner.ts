import { factKey } from './route-query.ts';
import { runPlanner, type PlannerInput, type PlannerOptions } from './planner-engine.ts';

export type { PlannerInput } from './planner-engine.ts';
export function runAgnesPlanner(input: PlannerInput, options: PlannerOptions) {
  return runPlanner(input, options, factKey);
}

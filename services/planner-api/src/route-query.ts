import { createHash } from 'node:crypto';
import type { RouteFact } from '@morrow/web-core';
export { departureTimeSchema, queryKey, transitDeparture } from '@morrow/planner-engine';

export function factKey(route: RouteFact): string {
  // The provider can return several alternatives for the same endpoints and minute.
  return 'route_' + createHash('sha256').update(JSON.stringify(route)).digest('hex').slice(0, 24);
}

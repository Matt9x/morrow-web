import type { Page } from '@playwright/test';

/** Planner-only tests use synthetic sessions (no gateway cookie). Keep their background
 * sync calls out of the real SQLite database; sync-lan.spec exercises CAS and expiry. */
export async function mockPlannerSync(page: Page) {
  let revision = 0;
  await page.route('**/api/sync/trips/*', route => {
    const request = route.request();
    if (request.method() !== 'PUT') return route.fulfill({ status: 404, json: { error: { code: 'TRIP_NOT_FOUND' } } });
    const { document } = request.postDataJSON();
    return route.fulfill({ json: { document, revision: ++revision, planningVersion: document.core.trip.planningVersion } });
  });
  await page.route('**/api/sync/conversations/*', route => {
    const request = route.request();
    const conversationId = new URL(request.url()).pathname.split('/').at(-1);
    const body = request.method() === 'PUT' ? request.postDataJSON() : null;
    return route.fulfill({ json: { conversationId, version: body ? body.expectedVersion + 1 : 0, messages: body?.messages ?? [] } });
  });
}

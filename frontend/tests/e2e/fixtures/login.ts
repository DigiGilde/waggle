import type { APIRequestContext, Page } from '@playwright/test';

/**
 * Dev-mode login helper for e2e tests.
 *
 * Phase 3 removed the password form from Login.vue (production uses OIDC).
 * POST /api/auth/login still exists as a dev-only sign-cookie endpoint when
 * WAGGLE_DEV_SYNTHETIC_AUTH=1 (set by start-stack.sh); it takes no body and
 * mints a synthetic-user session.
 */
export async function login(page: Page, opts: { onboarding?: boolean } = {}): Promise<void> {
  const res = await page.request.post('/api/auth/login');
  if (!res.ok()) {
    throw new Error(`dev-login failed: ${res.status()} ${await res.text()}`);
  }
  // The stack starts on an empty database, so without this every spec that seeds
  // cards is a first-time user: the tour adds a demo card, a coach-mark in the top
  // layer and a floating skip button, which shifts card counts and swallows clicks.
  // Pass { onboarding: true } to test the tour itself.
  if (!opts.onboarding) {
    for (const key of ['hint.token.v1', 'hint.inbox-tour.v1', 'hint.postvak-tour.v1']) {
      const seen = await page.request.post('/api/settings/hints-seen', { data: { key } });
      if (!seen.ok()) {
        throw new Error(`marking ${key} seen failed: ${seen.status()} ${await seen.text()}`);
      }
    }
  }
  await page.goto('/nog-te-doen');
  // Letter shortcuts are off in a new browser until the settings answer.
  await page.waitForFunction(() => localStorage.getItem('waggle-shortcuts-enabled') !== null);
}

/**
 * Look up the DB card-id (UUID) by the source_id that was sent in an import
 * bundle. Import generates fresh UUIDs for inserted cards (so the same
 * bundle can be imported by multiple users without colliding on the global
 * UNIQUE id), so tests cannot rely on the bundle's `id` matching what ends
 * up in the rendered DOM or the API.
 */
export async function findCardIdBySourceId(
  request: APIRequestContext,
  sourceId: string,
): Promise<string> {
  // Reading-list cards are returned by a separate endpoint, so check both.
  for (const url of ['/api/cards?limit=200', '/api/cards/reading-list']) {
    const resp = await request.get(url);
    if (!resp.ok()) {
      throw new Error(`${url} lookup failed: ${resp.status()} ${await resp.text()}`);
    }
    const body = (await resp.json()) as { items: Array<{ id: string; source_id: string }> };
    const card = body.items.find((c) => c.source_id === sourceId);
    if (card) return card.id;
  }
  throw new Error(`no card found with source_id=${sourceId}`);
}

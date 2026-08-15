import type { Page } from '@playwright/test';

import type { CardContent, CardContentResponse } from '../../../src/types/api';

/**
 * Card content stub for POST /api/mm/cards/content.
 *
 * A card row stores refs only; its message, author, attachments and reply
 * count come from Mattermost on demand. The e2e stack has no Mattermost
 * server at all, so a seeded card would render as a tombstone and no spec
 * could assert on what it says. This fills that endpoint in.
 *
 * Keyed by `source_id` - the MM post id the seed bundle sets - because that
 * is what a spec knows statically. The card id only exists after the import,
 * so the route handler maps id -> source_id from /api/cards itself, on first
 * use and whenever an unknown id turns up.
 */

export type CardContentOverrides = Partial<CardContent>;

export interface CardContentStub {
  /** Add or replace content after the stub is installed. `null` = post gone. */
  set(sourceId: string, content: CardContentOverrides | null): void;
}

export function makeCardContent(
  postId: string,
  overrides: CardContentOverrides = {},
): CardContent {
  return {
    post_id: postId,
    message: '',
    author_id: 'e2e-author',
    author_username: 'e2e',
    author_display_name: 'E2E Tester',
    author_avatar_version: 0,
    channel_display_name: '',
    channel_type: 'O',
    team_name: '',
    posted_at: new Date().toISOString(),
    reply_count: 0,
    attachments: [],
    ...overrides,
  };
}

export async function stubCardContent(
  page: Page,
  bySourceId: Record<string, CardContentOverrides | null> = {},
): Promise<CardContentStub> {
  const content = new Map<string, CardContentOverrides | null>(Object.entries(bySourceId));
  const sourceById = new Map<string, string>();

  async function refresh(): Promise<void> {
    // Not intercepted by this route (different path), so no recursion.
    for (const url of ['/api/cards?limit=200', '/api/cards/reading-list']) {
      const res = await page.request.get(url);
      if (!res.ok()) continue;
      const body = (await res.json()) as { items?: Array<{ id: string; source_id: string }> };
      for (const card of body.items ?? []) sourceById.set(card.id, card.source_id);
    }
  }

  await page.route('**/api/mm/cards/content', async (route) => {
    const ids = (route.request().postDataJSON() as { card_ids?: string[] } | null)?.card_ids ?? [];
    if (ids.some((id) => !sourceById.has(id))) await refresh();

    const items: Record<string, CardContent> = {};
    const missing: string[] = [];
    for (const id of ids) {
      const sourceId = sourceById.get(id) ?? id;
      const overrides = content.get(sourceId);
      if (overrides === null) {
        missing.push(id);
        continue;
      }
      items[id] = makeCardContent(sourceId, overrides ?? {});
    }
    const body: CardContentResponse = { items, missing };
    await route.fulfill({ json: body });
  });

  return {
    set(sourceId, overrides) {
      content.set(sourceId, overrides);
    },
  };
}

// Playwright matches routes in reverse registration order, so a second stub on
// the same page would shadow the first and drop its cards. Seed helpers that
// each know their own messages therefore share one stub per page.
const stubs = new WeakMap<Page, Promise<CardContentStub>>();

export function ensureCardContentStub(page: Page): Promise<CardContentStub> {
  let stub = stubs.get(page);
  if (!stub) {
    stub = stubCardContent(page);
    stubs.set(page, stub);
  }
  return stub;
}

import type { QueryClient } from '@tanstack/vue-query';
import type { RouteLocationRaw } from 'vue-router';

import { outgoingQk } from '../api/outgoingPosts';
import { selectProblemPosts } from '../components/cards/cardListConfig';
import type { ScheduledPostList } from '../types/api';
import type { OUTBOX_SECTION_ICON } from './cardIcons';

/** As the address of Uitgaande post has it. */
export type OutboxCategory = keyof typeof OUTBOX_SECTION_ICON;

export function outboxRoute(category: OutboxCategory): RouteLocationRaw {
  return { name: 'outbox-category', params: { category } };
}

/**
 * Where the address without a category leads: to what did not go out, if there
 * is any. Goes by what the menu has fetched, so that the choice is made before
 * there is a page to replace.
 */
export function outboxLanding(client: QueryClient): RouteLocationRaw {
  const posts = client.getQueryData<ScheduledPostList>(outgoingQk.topLevel('all'))?.items ?? [];
  return outboxRoute(selectProblemPosts(posts, 'all', new Map()).length > 0 ? 'mislukt' : 'wacht');
}

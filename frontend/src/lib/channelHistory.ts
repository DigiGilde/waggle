/**
 * The messages of one channel as the channel page holds them: the newest page,
 * refreshed by a poll, plus every older page the reader asked for. Opened at a
 * message it starts as a window around that one, which grows both ways until
 * it reaches the newest message.
 *
 * A refresh can only ever ask for the newest page again. These functions lay
 * such pages over what is already held without drawing a message twice and
 * without silently skipping one.
 */
import type { ChannelPostsResponse, ThreadMessage } from '../types/api';

export interface ChannelHistory {
  /** Oldest first. */
  messages: ThreadMessage[];
  /** The channel goes on before the oldest message held. */
  hasEarlier: boolean;
}

type Page = Pick<ChannelPostsResponse, 'messages' | 'has_earlier'>;

export const EMPTY_HISTORY: ChannelHistory = { messages: [], hasEarlier: false };

/** An older page, put before what is held. */
export function prependPage(history: ChannelHistory, page: Page): ChannelHistory {
  const held = new Set(history.messages.map((m) => m.post_id));
  return {
    messages: [...page.messages.filter((m) => !held.has(m.post_id)), ...history.messages],
    hasEarlier: page.has_earlier,
  };
}

/** A later page of a window into history, put after what is held. The window's
 *  own start stands: a page asked for by "after" cannot tell where that is. */
export function appendPage(
  history: ChannelHistory,
  page: Pick<ChannelPostsResponse, 'messages'>,
): ChannelHistory {
  const held = new Set(history.messages.map((m) => m.post_id));
  return {
    messages: [...history.messages, ...page.messages.filter((m) => !held.has(m.post_id))],
    hasEarlier: history.hasEarlier,
  };
}

/**
 * The newest page, laid over what is held. The page wins wherever it reaches:
 * that is where edits, reactions and deletions come from. `'gap'` when the page
 * neither touches what is held nor is the whole channel, so messages in between
 * would go missing.
 */
export function mergeLatest(history: ChannelHistory, page: Page): ChannelHistory | 'gap' {
  const whole = { messages: page.messages, hasEarlier: page.has_earlier };
  if (history.messages.length === 0 || !page.has_earlier) return whole;

  const held = new Set(history.messages.map((m) => m.post_id));
  if (!page.messages.some((m) => held.has(m.post_id))) return 'gap';

  const inPage = new Set(page.messages.map((m) => m.post_id));
  const pageStart = Date.parse(page.messages[0]!.posted_at);
  const older = history.messages.filter(
    (m) => !inPage.has(m.post_id) && Date.parse(m.posted_at) <= pageStart,
  );
  if (older.length === 0) return whole;
  return { messages: [...older, ...page.messages], hasEarlier: history.hasEarlier };
}

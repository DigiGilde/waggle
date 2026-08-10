import type { Card, ThreadMessage } from '../types/api';

/** Recognisable everywhere, and impossible to confuse with a real card id. */
export const ONBOARDING_CARD_ID = 'onboarding-demo';

export function isOnboardingCard(card: Pick<Card, 'id'>): boolean {
  return card.id === ONBOARDING_CARD_ID;
}

/**
 * A card that exists only while the tour runs, so the tour always has something
 * concrete to point at and never opens someone's real conversation. It is never
 * persisted and every control on it is disabled, so it cannot reach Mattermost.
 *
 * started_at puts it in "Doe nu"; the low position keeps it on top.
 */
export function buildOnboardingCard(now: Date): Card {
  const ts = now.toISOString();

  return {
    id: ONBOARDING_CARD_ID,
    account_id: null,
    source: 'mattermost',
    source_id: ONBOARDING_CARD_ID,
    track: 'inbox',
    position: 0,
    started_at: ts,
    completed_at: null,
    bubble_up_at: null,
    is_bubbled: false,
    viewed_at: null,
    cleanup_status: 'not_applicable',
    cleanup_attempts: 0,
    cleanup_last_error: null,
    cleanup_last_attempt_at: null,
    cleanup_scheduled_at: null,
    notes: '',
    created_at: ts,
    updated_at: ts,
    source_data: {
      post_id: ONBOARDING_CARD_ID,
      channel_id: 'onboarding',
      channel_name: 'rondleiding',
      channel_display_name: 'Rondleiding',
      channel_type: 'O',
      team_name: 'Waggle',
      permalink: '',
      author_id: 'waggle',
      author_username: 'waggle',
      author_display_name: 'Waggle',
      author_avatar_version: 0,
      message:
        'Dit is een voorbeeldbericht, alleen voor de rondleiding.\n\n'
        + 'Zo ziet een bericht eruit dat je in Mattermost hebt opgeslagen. '
        + 'Je kunt het gesprek lezen, antwoorden, en bepalen wat ermee gebeurt - '
        + 'zonder Mattermost te openen.\n\n'
        + 'Zodra de rondleiding klaar is, verdwijnt dit bericht vanzelf.',
      posted_at: ts,
      thread_root_id: null,
      reply_count: 2,
      update_at_ms: now.getTime(),
      auto_done_reason: null,
      attachments: [],
    },
  };
}

/** The thread behind the onboarding card. Read-only, so it never touches the API. */
export function buildOnboardingThread(now: Date): ThreadMessage[] {
  const ts = now.toISOString();
  const base = {
    author_id: 'waggle',
    author_username: 'waggle',
    author_display_name: 'Waggle',
    author_avatar_version: 0,
    posted_at: ts,
    is_saved: false,
    attachments: [],
    reactions: [],
  };

  return [
    {
      ...base,
      post_id: `${ONBOARDING_CARD_ID}-root`,
      message: 'Dit is een voorbeeldbericht, alleen voor de rondleiding.',
      is_root: true,
      is_saved: true,
    },
    {
      ...base,
      post_id: `${ONBOARDING_CARD_ID}-1`,
      author_display_name: 'Collega',
      author_username: 'collega',
      message: 'Zo ziet een antwoord in de thread eruit.',
      is_root: false,
    },
    {
      ...base,
      post_id: `${ONBOARDING_CARD_ID}-2`,
      message: 'Je leest het hele gesprek hier, zonder Mattermost te openen.',
      is_root: false,
    },
  ];
}

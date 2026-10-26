import type { NestableThread } from './nestedTimeline';
import type { Card, CardContent, ThreadMessage } from '../types/api';

/** What the tour hands the channel view instead of the two endpoints it cannot call. */
export interface OnboardingTimeline {
  channel: ThreadMessage[];
  thread: NestableThread;
}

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
    track: 'todo',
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
      permalink: '',
      thread_root_id: null,
      auto_done_reason: null,
    },
  };
}

/**
 * The message body for the demo card. Every other card gets this from
 * POST /api/mm/cards/content; this one has no post to fetch, so the content
 * layer answers it from here (see api/cardContent.ts).
 */
export function buildOnboardingContent(now: Date): CardContent {
  return {
    post_id: ONBOARDING_CARD_ID,
    message:
      'Dit is een voorbeeldbericht, alleen voor de rondleiding.\n\n'
      + 'Zo ziet een bericht eruit dat je in Mattermost hebt opgeslagen. '
      + 'Je kunt het gesprek lezen, antwoorden, en bepalen wat ermee gebeurt - '
      + 'zonder Mattermost te openen.\n\n'
      + 'Zodra de rondleiding klaar is, verdwijnt dit bericht vanzelf.',
    author_id: 'waggle',
    author_username: 'waggle',
    author_display_name: 'Waggle',
    author_avatar_version: 0,
    channel_display_name: 'Rondleiding',
    channel_type: 'O',
    team_name: 'Waggle',
    posted_at: now.toISOString(),
    reply_count: 2,
    attachments: [],
  };
}

/**
 * The channel around the onboarding card: a message before it, the card's own
 * message with a thread of two replies on it, and a message after. Read-only,
 * so it never touches the API; the view folds and nests it like a real window,
 * which is what the tour is pointing at.
 */
export function buildOnboardingTimeline(now: Date): OnboardingTimeline {
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();
  const waggle = {
    author_id: 'waggle',
    author_username: 'waggle',
    author_display_name: 'Waggle',
    author_avatar_version: 0,
    is_root: true,
    is_saved: false,
    root_id: '',
    reply_count: 0,
    attachments: [],
    reactions: [],
  };
  const collega = {
    ...waggle,
    author_id: 'collega',
    author_username: 'collega',
    author_display_name: 'Collega',
  };

  const root: ThreadMessage = {
    ...waggle,
    post_id: `${ONBOARDING_CARD_ID}-root`,
    message: 'Dit is een voorbeeldbericht, alleen voor de rondleiding.',
    posted_at: at(0),
    is_saved: true,
    reply_count: 2,
  };

  return {
    channel: [
      {
        ...collega,
        post_id: `${ONBOARDING_CARD_ID}-before`,
        message: 'Dit stond vlak voor het bewaarde bericht in het kanaal.',
        posted_at: at(-4),
      },
      root,
      {
        ...collega,
        post_id: `${ONBOARDING_CARD_ID}-after`,
        message: 'En dit is er daarna in het kanaal gezegd.',
        posted_at: at(5),
      },
    ],
    thread: {
      root_post_id: root.post_id,
      messages: [
        root,
        {
          ...collega,
          post_id: `${ONBOARDING_CARD_ID}-1`,
          message: 'Zo ziet een antwoord in de thread eruit.',
          posted_at: at(1),
          is_root: false,
          root_id: root.post_id,
        },
        {
          ...waggle,
          post_id: `${ONBOARDING_CARD_ID}-2`,
          message: 'Je leest het hele gesprek hier, zonder Mattermost te openen.',
          posted_at: at(2),
          is_root: false,
          root_id: root.post_id,
        },
      ],
    },
  };
}

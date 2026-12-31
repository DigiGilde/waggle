import type { Card, CardContent, ScheduledPost } from '../../types/api';
import type { PatchCardArgs } from '../../api/hooks';
import { ACTION_ICON, STAGE_ICON, TRACK_ICON } from '../../lib/cardIcons';
import { TODO_SECTION_DEFAULTS } from '../../lib/nogTeDoenSections';

// ---------------------------------------------------------------------------
// Shared card-matching predicate (identical for todo and reading-list)
// ---------------------------------------------------------------------------

/**
 * Message, author and channel label come from the content query, which may not
 * have landed yet; the channel name and the notes live on the card itself, so
 * those two keep matching while it does.
 */
export function cardMatchesQuery(
  card: Card,
  q: string,
  content: CardContent | undefined,
): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  return [
    content?.message ?? '',
    content?.author_display_name ?? '',
    content?.author_username ?? '',
    content?.channel_display_name ?? '',
    content?.team_name ?? '',
    card.source_data.channel_name ?? '',
    card.notes ?? '',
  ].some((s) => s.toLowerCase().includes(needle));
}

// ---------------------------------------------------------------------------
// Problem-post selection (scope varies per view - see scheduledScope)
// ---------------------------------------------------------------------------

export function selectProblemPosts(
  items: ScheduledPost[],
  scope: 'all' | 'own-cards',
  cardsById: Map<string, Card>,
): ScheduledPost[] {
  return items.filter((p) => {
    // New-message rows have no card, so they never belong to the 'own-cards' scope.
    if (scope === 'own-cards' && (p.card_id === null || !cardsById.has(p.card_id))) return false;
    // User-cancelled rows are not a "problem"; non-user-cancelled ones
    // (thread_changed / token_expired / mm_failure) belong in Verzendproblemen.
    return (
      p.state === 'failed'
      || (p.state === 'cancelled' && p.cancellation_reason !== 'cancelled_by_user')
    );
  });
}

// ---------------------------------------------------------------------------
// Card-row configuration types
// ---------------------------------------------------------------------------

export interface CardRowBuckets {
  isCompleted: boolean;
  isBubbleFuture: boolean;
  isBubbled: boolean;
  isNew: boolean;
  isDoeNu: boolean;
  isBacklog: boolean;
  isRead: boolean;
}

export interface CardRowActionCtx {
  card: Card;
  patch: { mutate: (args: PatchCardArgs) => void; isPending: { value: boolean } };
  markViewed: { mutate: (id: string) => void; isPending: { value: boolean } };
  cancelCleanup: { mutateAsync: (id: string) => Promise<unknown> };
  buckets: CardRowBuckets;
}

export interface CardRowQuickAction {
  key: string;
  icon: string | ((ctx: CardRowActionCtx) => string);
  label: string | ((ctx: CardRowActionCtx) => string);
  show: (ctx: CardRowActionCtx) => boolean;
  run: (ctx: CardRowActionCtx) => void;
  disabled: (ctx: CardRowActionCtx) => boolean;
}

export type CardRowMetaDate = { kind: 'posted' } | { kind: 'bubble-aware' };

export interface CardRowConfig {
  ariaLabel: (m: { author: string; channel: string }) => string;
  /** Never applies to a card in Nieuw: that one waits for a choice. */
  markViewedOnOpen: boolean;
  bodyClamp: 'none' | 'measure';
  bodyStyleVariant: 'todo' | 'reading-list';
  statusPills: 'todo' | 'none';
  attachments: boolean;
  metaDate: CardRowMetaDate;
  quickActions: CardRowQuickAction[];
  sourceIconSize: 'sm' | 'md';
  /** 'anchor-and-button': clicking the card shell opens the card (todo behavior).
   *  'anchor-only': only anchor/button elements open the card (reading-list). */
  openGuard: 'anchor-only' | 'anchor-and-button';
  /** Render the card's own note under the body (the Notities overview). */
  showNotes: boolean;
}

// ---------------------------------------------------------------------------
// Section-definition types
// ---------------------------------------------------------------------------

export interface CardSectionDef {
  kind: 'cards';
  key: string;
  /** What stands for it in the address. */
  slug: string;
  label: string;
  icon: string;
  sortable: boolean;
  pick: (p: Record<string, Card[]>) => Card[];
  emptyText: string;
  emptyTextSearching?: string;
  // Show the server-side total (via CardListView's `completedTotal`) instead of
  // the loaded-card count. The completed list is capped server-side, so its
  // length would otherwise plateau at the cap. Ignored while searching.
  countFromTotal?: boolean;
  /** Every card here is done or read and the label says so: rows skip their
   *  own state tag. */
  labelNamesState?: boolean;
}

export type SectionDef =
  | CardSectionDef
  | { kind: 'problems' };

export interface CardListViewConfig {
  sections: SectionDef[];
  // Section the tour's section-hint anchors to. Fixed rather than "first non-empty"
  // so the hint keeps explaining the same section; a newcomer's cards all land in
  // "nieuw", and the hint would otherwise drift there.
  hintSectionKey?: string;
  collapseDefaults: Record<string, boolean>;
  buildSections: (filtered: Card[], nowMs: number) => Record<string, Card[]>;
  scheduledScope: 'all' | 'own-cards';
  searchExpand: boolean;
  emptyState?: { icon: string; text: string; supportingText: string };
  rowConfig: CardRowConfig;
  searchPlaceholder: string;
  searchLabel: string;
}

/** The section an address names. Without one, or with one that is not there, all of them show. */
export function sectionBySlug(config: CardListViewConfig, slug: unknown): CardSectionDef | undefined {
  return config.sections.find((s): s is CardSectionDef => s.kind === 'cards' && s.slug === slug);
}

// ---------------------------------------------------------------------------
// Todo quick-actions
// ---------------------------------------------------------------------------

const todoQuickActions: CardRowQuickAction[] = [
  {
    key: 'to-doe-nu',
    icon: STAGE_ICON['doe-nu'],
    label: 'Naar doe nu',
    show: ({ buckets }) =>
      buckets.isNew || buckets.isBacklog || buckets.isBubbleFuture || buckets.isCompleted,
    run: ({ card, patch }) =>
      patch.mutate({
        id: card.id,
        started_at: new Date().toISOString(),
        completed_at: null,
        bubble_up_at: null,
      }),
    disabled: ({ patch }) => patch.isPending.value,
  },
  {
    key: 'to-reading-list',
    icon: TRACK_ICON.reading_list,
    label: 'Naar leeslijst',
    show: ({ buckets }) => buckets.isNew,
    run: ({ card, patch }) => patch.mutate({ id: card.id, track: 'reading_list' }),
    disabled: ({ patch }) => patch.isPending.value,
  },
  {
    key: 'to-backlog-new',
    icon: STAGE_ICON.backlog,
    label: 'Naar backlog',
    show: ({ buckets }) => buckets.isNew,
    run: ({ card, markViewed }) => markViewed.mutate(card.id),
    disabled: ({ markViewed }) => markViewed.isPending.value,
  },
  {
    key: 'to-backlog-other',
    icon: STAGE_ICON.backlog,
    label: 'Naar backlog',
    show: ({ buckets }) =>
      !buckets.isNew && (buckets.isDoeNu || buckets.isBubbleFuture || buckets.isCompleted),
    run: ({ card, patch }) =>
      patch.mutate({
        id: card.id,
        started_at: null,
        completed_at: null,
        bubble_up_at: null,
        ...leaveNieuwFields(card),
      }),
    disabled: ({ patch }) => patch.isPending.value,
  },
  {
    key: 'complete',
    icon: ACTION_ICON.complete,
    label: 'Voltooi',
    show: ({ card }) => card.completed_at === null,
    run: ({ card, patch, cancelCleanup }) => {
      patch.mutate({ id: card.id, completed_at: new Date().toISOString() });
      if (card.source === 'mattermost') {
        import('../../lib/cleanupNotification').then(({ scheduleCleanupNotification }) => {
          scheduleCleanupNotification({
            card,
            message: 'Voltooid',
            cancel: (id) => cancelCleanup.mutateAsync(id),
          });
        });
      }
    },
    disabled: ({ patch }) => patch.isPending.value,
  },
];

// ---------------------------------------------------------------------------
// Reading-list quick-actions
// ---------------------------------------------------------------------------

const readingListQuickActions: CardRowQuickAction[] = [
  {
    key: 'pop-bubble',
    icon: STAGE_ICON.ongelezen,
    label: 'Naar nog te lezen',
    show: ({ buckets }) => buckets.isBubbled,
    run: ({ card, patch }) => patch.mutate({ id: card.id, bubble_up_at: null }),
    disabled: ({ patch }) => patch.isPending.value,
  },
  {
    key: 'toggle-read',
    icon: ({ buckets }) => (buckets.isRead ? STAGE_ICON.ongelezen : ACTION_ICON.complete),
    label: ({ buckets }) => (buckets.isRead ? 'Naar nog te lezen' : 'Markeer als gelezen'),
    show: () => true,
    run: ({ card, patch, cancelCleanup, buckets }) => {
      const wasUnread = !buckets.isRead;
      patch.mutate({
        id: card.id,
        completed_at: buckets.isRead ? null : new Date().toISOString(),
      });
      if (wasUnread && card.source === 'mattermost') {
        import('../../lib/cleanupNotification').then(({ scheduleCleanupNotification }) => {
          scheduleCleanupNotification({
            card,
            message: 'Markeer als gelezen',
            cancel: (id) => cancelCleanup.mutateAsync(id),
          });
        });
      }
    },
    disabled: ({ patch }) => patch.isPending.value,
  },
];

// ---------------------------------------------------------------------------
// Concrete row configs
// ---------------------------------------------------------------------------

export const todoCardRowConfig: CardRowConfig = {
  ariaLabel: ({ author }) => `Mattermost bericht van ${author}`,
  markViewedOnOpen: true,
  bodyClamp: 'none',
  bodyStyleVariant: 'todo',
  statusPills: 'todo',
  attachments: true,
  metaDate: { kind: 'posted' },
  quickActions: todoQuickActions,
  sourceIconSize: 'sm',
  openGuard: 'anchor-and-button',
  showNotes: false,
};

export const readingListCardRowConfig: CardRowConfig = {
  ariaLabel: ({ author, channel }) => `Leeslijst-item van ${author} in ${channel}`,
  markViewedOnOpen: false,
  bodyClamp: 'measure',
  bodyStyleVariant: 'reading-list',
  statusPills: 'none',
  attachments: false,
  metaDate: { kind: 'bubble-aware' },
  quickActions: readingListQuickActions,
  sourceIconSize: 'md',
  openGuard: 'anchor-only',
  showNotes: false,
};

// Notities mixes both tracks; the reading-list variant fits both because it
// does not mark-viewed on open and has no todo-only pills. Quick actions are
// dropped: their labels are track-specific and half the page would get the
// wrong verb.
export const notesCardRowConfig: CardRowConfig = {
  ...readingListCardRowConfig,
  ariaLabel: ({ author, channel }) => `Kaart met notitie van ${author} in ${channel}`,
  quickActions: [],
  showNotes: true,
};

// ---------------------------------------------------------------------------
// Nog te doen section-builder + config
// ---------------------------------------------------------------------------

import { partitionTodoSections, leaveNieuwFields } from '../../lib/nogTeDoenSections';

function buildTodoSections(filtered: Card[], nowMs: number): Record<string, Card[]> {
  const s = partitionTodoSections(filtered, nowMs);
  return {
    'doe-nu': s.doeNu,
    'nieuw': s.nieuw,
    'backlog': s.backlog,
    'bubble-up': s.bubbleUp,
    'voltooid': s.voltooid,
  };
}

export const nogTeDoenCardListConfig: CardListViewConfig = {
  hintSectionKey: 'doe-nu',
  sections: [
    { kind: 'problems' },
    {
      kind: 'cards',
      key: 'doe-nu',
      slug: 'doe-nu',
      label: 'Doe nu',
      icon: STAGE_ICON['doe-nu'],
      sortable: true,
      pick: (p) => p['doe-nu'] ?? [],
      emptyText: 'Niks dat nu gedaan moet worden.',
    },
    {
      kind: 'cards',
      key: 'nieuw',
      slug: 'nieuw',
      label: 'Nieuw',
      icon: STAGE_ICON.nieuw,
      sortable: false,
      pick: (p) => p['nieuw'] ?? [],
      emptyText: 'Geen nieuwe kaarten.',
    },
    {
      kind: 'cards',
      key: 'backlog',
      slug: 'backlog',
      label: 'Backlog',
      icon: STAGE_ICON.backlog,
      sortable: true,
      pick: (p) => p['backlog'] ?? [],
      emptyText: 'Backlog is leeg.',
    },
    {
      kind: 'cards',
      key: 'bubble-up',
      slug: 'bubble-up',
      label: 'Bubble up in de toekomst',
      icon: STAGE_ICON['bubble-up'],
      sortable: false,
      pick: (p) => p['bubble-up'] ?? [],
      emptyText: 'Geen kaarten geparkeerd.',
    },
    {
      kind: 'cards',
      key: 'voltooid',
      slug: 'voltooid',
      label: 'Voltooid',
      icon: STAGE_ICON.voltooid,
      sortable: false,
      pick: (p) => p['voltooid'] ?? [],
      emptyText: 'Nog niks voltooid.',
      countFromTotal: true,
      labelNamesState: true,
    },
  ],
  collapseDefaults: TODO_SECTION_DEFAULTS,
  buildSections: buildTodoSections,
  scheduledScope: 'all',
  searchExpand: true,
  rowConfig: todoCardRowConfig,
  searchPlaceholder: 'Zoek op bericht, auteur, kanaal...',
  searchLabel: 'Zoeken in nog te doen',
};

// ---------------------------------------------------------------------------
// Reading-list section-builder + config
// ---------------------------------------------------------------------------

function buildReadingListSections(filtered: Card[], _nowMs: number): Record<string, Card[]> {
  const unread = filtered.filter((c) => !c.is_bubbled && c.completed_at === null);
  unread.sort((a, b) => b.position - a.position);
  return {
    'leeslijst-ongelezen': unread,
    'leeslijst-bubble': filtered.filter((c) => c.is_bubbled),
    'leeslijst-gelezen': filtered.filter((c) => !c.is_bubbled && c.completed_at !== null),
  };
}

export const readingListCardListConfig: CardListViewConfig = {
  sections: [
    { kind: 'problems' },
    {
      kind: 'cards',
      key: 'leeslijst-ongelezen',
      slug: 'nog-te-lezen',
      label: 'Nog te lezen',
      icon: STAGE_ICON.ongelezen,
      sortable: true,
      pick: (p) => p['leeslijst-ongelezen'] ?? [],
      emptyText: 'Niks te lezen.',
      emptyTextSearching: 'Geen items gevonden voor deze zoekterm.',
    },
    {
      kind: 'cards',
      key: 'leeslijst-bubble',
      slug: 'bubble-up',
      label: 'Bubble up in de toekomst',
      icon: STAGE_ICON['bubble-up'],
      sortable: false,
      pick: (p) => p['leeslijst-bubble'] ?? [],
      emptyText: 'Geen kaarten in de wacht.',
    },
    {
      kind: 'cards',
      key: 'leeslijst-gelezen',
      slug: 'gelezen',
      label: 'Gelezen',
      icon: STAGE_ICON.gelezen,
      sortable: false,
      pick: (p) => p['leeslijst-gelezen'] ?? [],
      emptyText: 'Niks gelezen.',
      labelNamesState: true,
    },
  ],
  collapseDefaults: {
    'leeslijst-ongelezen': true,
    'leeslijst-bubble': false,
    'leeslijst-gelezen': false,
  },
  buildSections: buildReadingListSections,
  scheduledScope: 'own-cards',
  searchExpand: false,
  emptyState: {
    icon: TRACK_ICON.reading_list,
    text: 'Nog niks in je leeslijst',
    supportingText: 'Gebruik de Leeslijst-knop op een kaart om \'m hierheen te verplaatsen.',
  },
  rowConfig: readingListCardRowConfig,
  searchPlaceholder: 'Zoek in je leeslijst...',
  searchLabel: 'Zoeken in leeslijst',
};

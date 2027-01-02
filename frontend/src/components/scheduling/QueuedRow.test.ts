import { mount } from '@vue/test-utils';
import type { VueWrapper } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

// The quoted original resolves its mentions; none to resolve here.
vi.mock('../../api/mentions', () => ({
  useResolvedMentions: () => ({ data: { value: {} } }),
}));

import QueuedRow from './QueuedRow.vue';
import type { Card, CardContent, ScheduledPost } from '../../types/api';

function makePost(overrides: Partial<ScheduledPost> = {}): ScheduledPost {
  return {
    id: 'post-1',
    card_id: 'card-1',
    account_id: 'acc-1',
    channel_id: null,
    channel_type: null,
    channel_display_name: null,
    team_display_name: null,
    state: 'scheduled',
    content: 'Hallo daar',
    scheduled_at: '2026-05-01T09:00:00.000Z',
    sequence: 0,
    abort_on_thread_change: false,
    mark_card_done_on_send: false,
    cancellation_reason: null,
    cancellation_detail: null,
    files: [],
    sent_post_id: null,
    sending_attempts: 0,
    last_error: null,
    last_attempt_at: null,
    created_at: '2026-04-27T00:00:00Z',
    updated_at: '2026-04-27T00:00:00Z',
    ...overrides,
  };
}

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 'card-1',
    account_id: 'acc-1',
    source: 'mattermost',
    source_id: 'p1',
    track: 'todo',
    position: 100,
    started_at: null,
    completed_at: null,
    bubble_up_at: null,
    is_bubbled: false,
    viewed_at: null,
    cleanup_status: 'not_applicable',
    cleanup_attempts: 0,
    cleanup_last_error: null,
    cleanup_last_attempt_at: null,
    cleanup_scheduled_at: null,
    source_data: {
      post_id: 'p1',
      channel_id: 'c1',
      channel_name: 'town-square',
      permalink: 'https://mm.example.com/team/pl/p1',
      thread_root_id: null,
    },
    notes: '',
    created_at: '2026-04-27T00:00:00Z',
    updated_at: '2026-04-27T00:00:00Z',
    ...overrides,
  };
}

function makeContent(overrides: Partial<CardContent> = {}): CardContent {
  return {
    post_id: 'p1',
    message: 'De oorspronkelijke vraag',
    author_id: 'u1',
    author_username: 'sam',
    author_display_name: 'Sam Example',
    author_avatar_version: 0,
    channel_display_name: 'Town Square',
    channel_type: 'O',
    team_name: 'team',
    posted_at: '2026-04-27T00:00:00Z',
    reply_count: 0,
    attachments: [],
    ...overrides,
  };
}

// The labelled actions are nldd-buttons whose label is their `text` attribute.
// Their hint lives on a wrapping nldd-tooltip, so matching the label keeps these
// assertions about the action rather than about the hint copy.
function labelledBtn(wrapper: VueWrapper, label: string) {
  const btn = wrapper.find(`nldd-button[text="${label}"]`);
  return btn.exists() ? btn : undefined;
}

describe('QueuedRow state tag (stateTag prop)', () => {
  it('shows a state tag with the state label when stateTag is true', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'failed' }), card: null, stateTag: true },
    });
    const tag = wrapper.find('nldd-tag');
    expect(tag.exists()).toBe(true);
    expect(tag.attributes('text')).toBe('Mislukt');
    expect(tag.attributes('color')).toBe('critical');
  });

  it('reflects the state for a different post state (sent)', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'sent' }), card: null, stateTag: true },
    });
    const tag = wrapper.find('nldd-tag');
    expect(tag.exists()).toBe(true);
    expect(tag.attributes('text')).toBe('Verzonden');
    expect(tag.attributes('color')).toBe('success');
  });

  it('labels a draft row rather than rendering an empty tag', () => {
    // Drafts and scheduled posts share one table and one id space, so 'draft'
    // is part of the state union and the label map has to cover it.
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'draft' }), card: null, stateTag: true },
    });
    const tag = wrapper.find('nldd-tag');
    expect(tag.exists()).toBe(true);
    expect(tag.attributes('text')).toBe('Concept');
    expect(tag.attributes('color')).toBe('neutral');
  });

  it('shows no state tag when stateTag is false', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'failed' }), card: null, stateTag: false },
    });
    expect(wrapper.find('nldd-tag').exists()).toBe(false);
  });

  it('shows no state tag by default (prop omitted), as used in the sectioned views', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'failed' }), card: null },
    });
    expect(wrapper.find('nldd-tag').exists()).toBe(false);
  });
});

describe('QueuedRow own-content label', () => {
  it('labels a thread reply "Antwoord"', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ destination: 'thread' }), card: null },
    });
    expect(wrapper.text()).toContain('Antwoord');
  });

  // The row stores no channel, so the name is rebuilt from the card's live
  // content - and from its slug until that content lands.
  it('names the channel a channel-destined reply goes to', () => {
    const wrapper = mount(QueuedRow, {
      props: {
        post: makePost({ destination: 'channel' }),
        card: makeCard(),
        cardContent: makeContent({ channel_display_name: 'Algemeen' }),
      },
    });
    expect(wrapper.text()).toContain('Bericht in kanaal Algemeen');
  });

  it('names it from the card slug while the content is still loading', () => {
    const wrapper = mount(QueuedRow, {
      props: {
        post: makePost({ destination: 'channel' }),
        card: makeCard(),
        cardContent: null,
      },
    });
    expect(wrapper.text()).toContain('Bericht in kanaal town-square');
  });

  it('stays generic when the card is not in the loaded lists', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ destination: 'channel' }), card: null },
    });
    expect(wrapper.text()).toContain('Bericht in het kanaal');
  });

  it('still labels a card-less row "Bericht"', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ card_id: null }), card: null },
    });
    expect(wrapper.text()).toContain('Bericht');
  });
});

describe('QueuedRow own content', () => {
  it('renders the message as markdown, not as its raw syntax', () => {
    const wrapper = mount(QueuedRow, {
      props: {
        post: makePost({ content: 'Praat met [Pub.nl](https://pub.nl/) over **dit**' }),
        card: null,
      },
    });
    const link = wrapper.find('a[href="https://pub.nl/"]');
    expect(link.text()).toBe('Pub.nl');
    expect(wrapper.find('strong').text()).toBe('dit');
    expect(wrapper.text()).not.toContain('](');
  });

  it('keeps a link intact past the old 120-character cut', () => {
    const url = `https://example.com/${'a'.repeat(150)}`;
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ content: `Zie [dit stuk](${url})` }), card: null },
    });
    expect(wrapper.find(`a[href="${url}"]`).exists()).toBe(true);
  });

  it('marks an empty message', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ content: '  ' }), card: null },
    });
    expect(wrapper.text()).toContain('(leeg bericht)');
  });
});

const OPEN_LABEL = 'Bewerken';
const RESEND_LABEL = 'Opnieuw verzenden';
const DISMISS_LABEL = 'Niet verzenden';

// A stopped message is never lost: every kind can be taken back as a draft, can
// go out again as it is, or can be let go on purpose.
describe('QueuedRow stopped-row actions (Bewerken, Opnieuw verzenden, Niet verzenden)', () => {
  const kinds = [
    ['card row', (o: Partial<ScheduledPost>) => makePost(o)],
    ['new message', (o: Partial<ScheduledPost>) => makeNewMessagePost(o)],
    ['card-less reply', (o: Partial<ScheduledPost>) => makeNewMessagePost({ root_id: 'root-1', ...o })],
  ] as const;

  it.each(kinds)('a failed or cancelled %s offers all three', (_kind, make) => {
    for (const state of ['failed', 'cancelled'] as const) {
      const wrapper = mount(QueuedRow, { props: { post: make({ state }), card: null } });
      expect(labelledBtn(wrapper, OPEN_LABEL)).toBeDefined();
      expect(labelledBtn(wrapper, RESEND_LABEL)).toBeDefined();
      expect(labelledBtn(wrapper, DISMISS_LABEL)).toBeDefined();
    }
  });

  it.each(['sending', 'sent'] as const)('a %s row offers none of them', (state) => {
    const wrapper = mount(QueuedRow, { props: { post: makePost({ state }), card: null } });
    expect(labelledBtn(wrapper, OPEN_LABEL)).toBeUndefined();
    expect(labelledBtn(wrapper, RESEND_LABEL)).toBeUndefined();
    expect(labelledBtn(wrapper, DISMISS_LABEL)).toBeUndefined();
  });

  // A waiting row has the same words on two of its buttons, for its own actions.
  it('a waiting row edits and cancels instead, and has nothing to resend', async () => {
    const wrapper = mount(QueuedRow, { props: { post: makePost(), card: null } });
    expect(labelledBtn(wrapper, RESEND_LABEL)).toBeUndefined();
    await labelledBtn(wrapper, OPEN_LABEL)!.trigger('click');
    await labelledBtn(wrapper, DISMISS_LABEL)!.trigger('click');
    expect(wrapper.emitted('edit')).toHaveLength(1);
    expect(wrapper.emitted('cancel')).toHaveLength(1);
    expect(wrapper.emitted('open')).toBeUndefined();
    expect(wrapper.emitted('dismiss')).toBeUndefined();
  });

  it('emits open, resend and dismiss', async () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makeNewMessagePost({ root_id: 'root-1', state: 'failed' }), card: null },
    });
    await labelledBtn(wrapper, OPEN_LABEL)!.trigger('click');
    await labelledBtn(wrapper, RESEND_LABEL)!.trigger('click');
    await labelledBtn(wrapper, DISMISS_LABEL)!.trigger('click');
    expect(wrapper.emitted('open')).toHaveLength(1);
    expect(wrapper.emitted('resend')).toHaveLength(1);
    expect(wrapper.emitted('dismiss')).toHaveLength(1);
  });

  it('asks a decision about a held-back message instead of reporting a fault', async () => {
    const wrapper = mount(QueuedRow, {
      props: {
        post: makePost({
          state: 'cancelled',
          cancellation_reason: 'thread_changed',
          cancellation_detail: '1 nieuw bericht sinds inplannen',
        }),
        card: null,
        stateTag: true,
      },
    });
    expect(wrapper.find('nldd-tag').attributes('text')).toBe('Tegengehouden');
    expect(wrapper.text()).toContain('Tegengehouden: 1 nieuw bericht sinds inplannen');
    expect(wrapper.text()).not.toContain('Probleem:');
    expect(labelledBtn(wrapper, RESEND_LABEL)).toBeUndefined();
    await labelledBtn(wrapper, 'Toch verzenden')!.trigger('click');
    expect(wrapper.emitted('resend')).toHaveLength(1);
  });

  it('disables Bewerken while it is under way, so a second click cannot open twice', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'failed' }), card: null, opening: true },
    });
    expect(labelledBtn(wrapper, OPEN_LABEL)!.attributes('disabled')).toBeDefined();
  });
});

// Thread context (channel, author, the original message) is fetched per card
// now; the channel slug is the one piece the card itself still carries.
describe('QueuedRow card context', () => {
  it('renders channel, author and the original message from the content', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost(), card: makeCard(), cardContent: makeContent() },
    });
    expect(wrapper.text()).toContain('kanaal Town Square');
    expect(wrapper.text()).toContain('Sam Example');
    expect(wrapper.text()).toContain('De oorspronkelijke vraag');
    expect(wrapper.text()).not.toContain('Open kaart');
  });

  it('falls back to the channel slug on the card while the content loads', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost(), card: makeCard(), cardContent: null },
    });
    expect(wrapper.text()).toContain('kanaal town-square');
    expect(wrapper.text()).not.toContain('Sam Example');
  });

  it('drops the author chip for a DM, where the channel label is already the name', () => {
    const wrapper = mount(QueuedRow, {
      props: {
        post: makePost(),
        card: makeCard(),
        cardContent: makeContent({ channel_type: 'D', author_username: 'noor' }),
      },
    });
    expect(wrapper.text()).toContain('@noor');
    expect(wrapper.text()).not.toContain('Sam Example');
  });

  it('hands the content attachments to the preview', () => {
    const wrapper = mount(QueuedRow, {
      props: {
        post: makePost(),
        card: makeCard(),
        cardContent: makeContent({
          attachments: [
            { id: 'f1', name: 'notulen.pdf', mime_type: 'application/pdf', kind: 'pdf' },
          ],
        }),
      },
    });
    expect(wrapper.find('nldd-button[text="notulen.pdf"]').exists()).toBe(true);
  });

  it('degrades to the plain open button for a card it has no content for at all', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost(), card: null, cardContent: null },
    });
    expect(wrapper.text()).toContain('Open kaart');
  });
});

/** A new-message new message: no card, the target lives denormalised on the row. */
function makeNewMessagePost(overrides: Partial<ScheduledPost> = {}): ScheduledPost {
  return makePost({
    card_id: null,
    channel_id: 'ch-1',
    channel_type: 'O',
    channel_display_name: 'Town Square',
    team_display_name: 'Dev',
    ...overrides,
  });
}


describe('QueuedRow new-message rows', () => {
  it('shows the stored target instead of card context and has no card to open', async () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makeNewMessagePost(), card: null },
    });
    expect(wrapper.text()).toContain('kanaal Town Square · Dev');
    const card = wrapper.find('nldd-card');
    expect(card.attributes('button')).toBeUndefined();
    expect(card.attributes('accessible-label')).toBeUndefined();
    await card.trigger('click');
    expect(wrapper.emitted('openCard')).toBeUndefined();
  });

  it('a card row is a card-opening button, named after what it opens', async () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost(), card: makeCard(), cardContent: makeContent() },
    });
    const card = wrapper.find('nldd-card');
    expect(card.attributes('button')).toBeDefined();
    expect(card.attributes('accessible-label')).toBe('Open kaart: kanaal Town Square, Sam Example');
    await card.trigger('click');
    expect(wrapper.emitted('openCard')).toHaveLength(1);
  });

  it('names the card-opening button plainly when there is no context to name', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost(), card: null },
    });
    expect(wrapper.find('nldd-card').attributes('accessible-label')).toBe('Open kaart');
  });

  it('an action click bubbling up to the card does not open it', async () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost(), card: makeCard() },
    });
    await labelledBtn(wrapper, 'Verzend nu')!.trigger('click');
    expect(wrapper.emitted('sendNow')).toHaveLength(1);
    expect(wrapper.emitted('openCard')).toBeUndefined();
  });

  it('tints the surface of a stopped row only', () => {
    const tinted = (state: ScheduledPost['state']) =>
      mount(QueuedRow, { props: { post: makePost({ state }), card: null } })
        .find('nldd-card')
        .attributes('background');
    expect(tinted('failed')).toBe('tinted');
    expect(tinted('cancelled')).toBe('tinted');
    expect(tinted('scheduled')).toBe('base');
  });

  it('gives the row the page was opened at a surface of its own', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'failed' }), card: null, highlighted: true },
    });
    expect(wrapper.find('nldd-card').attributes('background')).toBe('accent-tinted');
  });

  it('labels a DM target with the stored display name', () => {
    const wrapper = mount(QueuedRow, {
      props: {
        post: makeNewMessagePost({
          channel_type: 'D',
          channel_display_name: 'Noor',
          team_display_name: null,
        }),
        card: null,
      },
    });
    expect(wrapper.text()).toContain('Noor');
  });

  it.each([
    ['new message', makeNewMessagePost()],
    ['card-less reply', makeNewMessagePost({ root_id: 'root-1' })],
  ])('pending %s: offers edit, send-now and cancel', async (_, post) => {
    const wrapper = mount(QueuedRow, { props: { post, card: null } });
    const edit = labelledBtn(wrapper, 'Bewerken');
    expect(edit).toBeDefined();
    expect(labelledBtn(wrapper, 'Verzend nu')).toBeDefined();
    expect(labelledBtn(wrapper, 'Niet verzenden')).toBeDefined();
    await edit!.trigger('click');
    expect(wrapper.emitted('edit')).toHaveLength(1);
  });

  // A Postvak reply has no card and still answers a thread: `root_id` is what
  // says so (WDR-0011). Without reading it the row reads as a loose channel
  // message and offers to turn a reply into a new-message concept.
  it('a card-less reply reads as a reply, not as a new message', () => {
    const wrapper = mount(QueuedRow, {
      props: {
        post: makeNewMessagePost({ root_id: 'root-1', state: 'failed' }),
        card: null,
      },
    });
    expect(wrapper.text()).toContain('Antwoord');
    expect(wrapper.text()).not.toContain('Bericht in');
  });

  it('a card-less reply aimed at the channel says the channel', () => {
    const wrapper = mount(QueuedRow, {
      props: {
        post: makeNewMessagePost({ root_id: 'root-1', destination: 'channel' }),
        card: null,
      },
    });
    expect(wrapper.text()).toContain('Bericht in kanaal Town Square');
  });

});

describe('QueuedRow preview length', () => {
  const more = (w: VueWrapper) => w.find('nldd-button[text="Meer lezen"]');
  const less = (w: VueWrapper) => w.find('nldd-button[text="Inklappen"]');

  it('a short message needs no toggle', () => {
    const wrapper = mount(QueuedRow, { props: { post: makePost(), card: null } });
    expect(more(wrapper).exists()).toBe(false);
  });

  it('a long message opens to its full text and folds back', async () => {
    const long = `${'woord '.repeat(100)}SLOT`;
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ content: long }), card: null },
    });
    expect(wrapper.text()).not.toContain('SLOT');

    await more(wrapper).trigger('click');
    expect(wrapper.text()).toContain('SLOT');
    expect(less(wrapper).attributes('expanded')).toBeDefined();
    // The card overlay opens the card; the toggle must not.
    expect(wrapper.emitted('openCard')).toBeUndefined();

    await less(wrapper).trigger('click');
    expect(wrapper.text()).not.toContain('SLOT');
    expect(more(wrapper).attributes('expanded')).toBeUndefined();
  });
});

describe('QueuedRow forgotten edit', () => {
  const line = '[data-test="forgotten-edit"]';
  const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

  it('flags a held post that is 5 minutes past its time', () => {
    const wrapper = mount(QueuedRow, {
      props: {
        post: makePost({ scheduled_at: at(-6 * 60_000), editing_until: at(60_000) }),
        card: null,
      },
    });
    expect(wrapper.get(line).text()).toBe(
      'Let op: Wacht op een bewerking die nog openstaat. Sla die op of annuleer hem.',
    );
  });

  it('stays quiet when the hold is not that old', () => {
    const wrapper = mount(QueuedRow, {
      props: {
        post: makePost({ scheduled_at: at(-60_000), editing_until: at(60_000) }),
        card: null,
      },
    });
    expect(wrapper.find(line).exists()).toBe(false);
  });

  it('stays quiet without a hold', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ scheduled_at: at(-6 * 60_000) }), card: null },
    });
    expect(wrapper.find(line).exists()).toBe(false);
  });
});

describe('QueuedRow send progress', () => {
  it.each([
    [90_000, true],
    [5_000, false],
  ])('after %i ms of sending, says it is checking: %s', (ago, checking) => {
    const post = makePost({
      state: 'sending',
      last_attempt_at: new Date(Date.now() - ago).toISOString(),
    });
    const wrapper = mount(QueuedRow, { props: { post, card: null } });
    expect(wrapper.find('[data-test="send-progress"]').exists()).toBe(checking);
    expect(wrapper.find('nldd-text[text="Wordt nu verzonden..."]').exists()).toBe(!checking);
  });
});

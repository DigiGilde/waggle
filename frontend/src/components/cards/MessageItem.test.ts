import { VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import MessageItem from './MessageItem.vue';
import { cardReactionTarget } from '../composer/reactionTarget';
import type { ThreadMessage } from '../../types/api';

function msg(over: Partial<ThreadMessage> = {}): ThreadMessage {
  return {
    post_id: 'p-1',
    author_id: 'u-1',
    author_username: 'noor',
    author_display_name: 'Noor Visser',
    message: 'hallo **wereld**',
    posted_at: '2026-07-14T08:06:00+00:00',
    is_root: false,
    is_saved: false,
    attachments: [],
    reactions: [],
    ...over,
  };
}

function mountItem(over: Partial<ThreadMessage> = {}, indented = false) {
  return mount(MessageItem, {
    props: {
      msg: msg(over),
      target: cardReactionTarget('card-1'),
      accountId: 'acct-1',
      mentions: {},
      currentUser: null,
      indented,
    },
    global: {
      // MessageItem always renders ReactionBar, whose mutations call
      // useQueryClient() at setup time.
      plugins: [VueQueryPlugin],
    },
  });
}

describe('MessageItem', () => {
  it('renders the author and the markdown body', () => {
    const w = mountItem();
    expect(w.text()).toContain('Noor Visser');
    expect(w.html()).toContain('<strong>wereld</strong>');
  });

  it('marks the saved message so consumers can scroll to it', () => {
    expect(mountItem({ is_saved: true }).attributes('data-saved')).toBe('true');
    expect(mountItem({ is_saved: false }).attributes('data-saved')).toBeUndefined();
  });

  // The Postvak names its unread messages without framing them: read history
  // there is on request, so nothing marks where it ends.
  it('marks an unread message without giving it a frame', () => {
    const plain = mountItem();
    const unread = mount(MessageItem, {
      props: {
        msg: msg(),
        target: cardReactionTarget('card-1'),
        accountId: 'acct-1',
        mentions: {},
        currentUser: null,
        unread: true,
      },
      global: { plugins: [VueQueryPlugin] },
    });

    expect(unread.attributes('data-unread')).toBe('true');
    expect(unread.attributes('aria-current')).toBe('true');
    expect(plain.attributes('data-unread')).toBeUndefined();
    expect(unread.classes().sort()).toEqual(plain.classes().sort());
  });

  it('falls back to the username when there is no display name', () => {
    expect(mountItem({ author_display_name: '' }).text()).toContain('noor');
  });

  it('renders a file card for a non-image attachment', () => {
    const w = mountItem({
      attachments: [
        { id: 'f-1', name: 'notulen.pdf', mime_type: 'application/pdf' },
      ],
    });
    expect(w.find('nldd-button').attributes('text')).toBe('notulen.pdf');
  });

  // A plain link served an HTML file as a download: the proxy only renders one
  // behind ?preview=html, which the file card's own preview asks for.
  it('opens an HTML attachment in the sandboxed preview', async () => {
    const w = mount(MessageItem, {
      props: {
        msg: msg({ attachments: [{ id: 'f-1', name: 'rapport.html', mime_type: 'text/html' }] }),
        target: cardReactionTarget('card-1'),
        accountId: 'acct-1',
        mentions: {},
        currentUser: null,
      },
      // happy-dom refuses to load the iframe and logs it; the frame itself is
      // AttachmentPreview's to test.
      global: { plugins: [VueQueryPlugin], stubs: { HtmlPreviewModal: true } },
    });
    await w.find('[accessible-label="rapport.html previewen"]').trigger('click');
    expect(w.findComponent({ name: 'HtmlPreviewModal' }).exists()).toBe(true);
  });

  // Every image of the message, so the lightbox can step to the next and
  // previous one; the index is the one that was clicked.
  it('opens the lightbox on the clicked image, with the rest of the message beside it', async () => {
    const w = mountItem({
      attachments: [
        { id: 'f-1', name: 'eerste.png', mime_type: 'image/png' },
        { id: 'f-2', name: 'notulen.pdf', mime_type: 'application/pdf' },
        { id: 'f-3', name: 'tweede.png', mime_type: 'image/png' },
      ],
    });
    await w.find('[aria-label="Afbeelding tweede.png vergroten"]').trigger('click');
    expect(w.emitted('openImages')?.[0]).toEqual([
      [
        { src: '/api/mm/file/f-1?account_id=acct-1', alt: 'eerste.png' },
        { src: '/api/mm/file/f-3?account_id=acct-1', alt: 'tweede.png' },
      ],
      1,
    ]);
  });

  it('shows its reactions without taking one when read only', () => {
    const reactions = [{ emoji: 'tada', count: 1, mine: false }];
    const open = mountItem({ reactions });
    expect(open.find('[aria-label="tada 1"]').attributes('aria-disabled')).toBeUndefined();
    expect(open.find('[aria-label="Voeg reactie toe"]').exists()).toBe(true);

    const readOnly = mount(MessageItem, {
      props: {
        msg: msg({ reactions }),
        target: cardReactionTarget('card-1'),
        accountId: 'acct-1',
        mentions: {},
        currentUser: null,
        readOnly: true,
      },
      global: { plugins: [VueQueryPlugin] },
    });
    expect(readOnly.find('[aria-label="tada 1"]').attributes('aria-disabled')).toBe('true');
    expect(readOnly.find('[aria-label="Voeg reactie toe"]').exists()).toBe(false);
  });

  it('applies the reply-indent class only when indented', () => {
    const plain = mountItem();
    const indented = mountItem({}, true);
    const extra = indented.classes().filter((c) => !plain.classes().includes(c));
    expect(extra).toHaveLength(1);
  });
});

describe('the timestamp notation', () => {
  // The Postvak stream dates everything relatively; a thread's own message
  // arriving in the card view's absolute notation read as a second style
  // three lines apart.
  it('follows relativeTime when the surrounding stream asks for it', () => {
    const props = {
      msg: msg(),
      target: cardReactionTarget('card-1'),
      accountId: 'acct-1',
      mentions: {},
      currentUser: null,
    };
    const global = { plugins: [VueQueryPlugin] };

    const absolute = mount(MessageItem, { props, global });
    const relative = mount(MessageItem, { props: { ...props, relativeTime: true }, global });

    expect(absolute.text()).toContain('2026');
    expect(relative.text()).not.toContain('2026');
    expect(relative.text()).toContain('geleden');
  });
});

import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, ref, type Ref } from 'vue';

import ChannelContextView from './ChannelContextView.vue';
import MessageItem from './MessageItem.vue';
import { qk } from '../../api/hooks';
import type { NestableThread } from '../../lib/nestedTimeline';
import type { ChannelContextResponse, ThreadMessage, ThreadResponse } from '../../types/api';

const fetchPreviousPage = vi.fn();
const fetchNextPage = vi.fn();
const refetch = vi.fn();
const refetchThread = vi.fn();
const useThreadSpy = vi.fn();
const contextEnabledSpy = vi.fn();

const q = {
  pages: null as ChannelContextResponse[] | null,
  isLoading: false,
  isError: false,
  isPaused: false,
  hasPreviousPage: false,
  hasNextPage: false,
  isFetchingPreviousPage: false,
  isFetchingNextPage: false,
};

const t = {
  data: null as ThreadResponse | null,
  isLoading: false,
  isError: false,
  isPaused: false,
};

const openedThreads = {
  threads: new Map<string, ThreadResponse>(),
  pending: new Set<string>(),
  failed: new Set<string>(),
  refetching: new Set<string>(),
};
const postThreadIdsSpy = vi.fn();

interface QueryStub {
  data: Ref<{ pages: ChannelContextResponse[] } | undefined>;
  isLoading: Ref<boolean>;
  isError: Ref<boolean>;
  isPaused: Ref<boolean>;
  hasPreviousPage: Ref<boolean>;
  hasNextPage: Ref<boolean>;
  isFetchingPreviousPage: Ref<boolean>;
  isFetchingNextPage: Ref<boolean>;
}

// The live stubs of the mounted view, so a test can move a query on mid-flight
// (a page arriving, a direction running out, the thread landing late).
let stub: QueryStub | null = null;
let threadStub: { data: Ref<ThreadResponse | undefined>; isError: Ref<boolean> } | null = null;

// Only the two read queries are faked: MessageItem -> ReactionBar needs the real
// mutation hooks, and the view drops its window under the real query key.
//
// Disabling a query stops it fetching; it keeps serving whatever the shared
// cache entry holds, and its page flags follow from that data. Zeroing those
// here would hide exactly the chrome a disabled window can still render.
vi.mock('../../api/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/hooks')>()),
  useChannelContext: (cardId: string, enabled: Ref<boolean>) => {
    contextEnabledSpy(enabled.value);
    const on = enabled.value;
    stub = {
      data: ref(q.pages ? { pages: q.pages } : undefined),
      isLoading: ref(on && q.isLoading),
      isError: ref(on && q.isError),
      isPaused: ref(on && q.isPaused),
      hasPreviousPage: ref(q.hasPreviousPage),
      hasNextPage: ref(q.hasNextPage),
      isFetchingPreviousPage: ref(on && q.isFetchingPreviousPage),
      isFetchingNextPage: ref(on && q.isFetchingNextPage),
    };
    return { ...stub, fetchPreviousPage, fetchNextPage, refetch };
  },
  useThread: (cardId: () => string, enabled: () => boolean) => {
    useThreadSpy(cardId, enabled);
    threadStub = { data: ref(t.data ?? undefined), isError: ref(enabled() && t.isError) };
    return {
      ...threadStub,
      isLoading: ref(enabled && t.isLoading),
      isPaused: ref(enabled && t.isPaused),
      refetch: refetchThread,
    };
  },
  usePostThreads: (cardId: () => string, postIds: () => string[]) => {
    postThreadIdsSpy(cardId, postIds);
    // Read through on every access: a test moves the sets after mount.
    return computed(() => ({
      threads: openedThreads.threads,
      pending: new Set([...openedThreads.pending].filter((id) => postIds().includes(id))),
      failed: new Set([...openedThreads.failed].filter((id) => postIds().includes(id))),
      refetching: new Set([...openedThreads.refetching].filter((id) => postIds().includes(id))),
    }));
  },
}));

const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});

function msg(over: Partial<ThreadMessage> = {}): ThreadMessage {
  return {
    post_id: 'p-1',
    author_id: 'u-1',
    author_username: 'noor',
    author_display_name: 'Noor Visser',
    message: 'zal ik ze intrekken?',
    posted_at: '2026-07-14T08:03:00+00:00',
    is_root: false,
    is_saved: false,
    reply_count: 0,
    attachments: [],
    reactions: [],
    ...over,
  };
}

const anchorMsg = msg({
  post_id: 'p-anchor',
  author_id: 'u-2',
  author_username: 'sam',
  author_display_name: 'Sam Bakker',
  message: 'akkoord',
  posted_at: '2026-07-14T08:06:00+00:00',
  is_saved: true,
});

function page(over: Partial<ChannelContextResponse> = {}): ChannelContextResponse {
  return {
    messages: [msg({ post_id: 'p-b1' }), anchorMsg],
    saved_post_id: 'p-anchor',
    has_more_before: true,
    has_more_after: false,
    oldest_post_id: 'p-b1',
    newest_post_id: 'p-anchor',
    ...over,
  };
}

function threadResponse(over: Partial<ThreadResponse> = {}): ThreadResponse {
  return {
    root_post_id: 'p-anchor',
    saved_post_id: 'p-anchor',
    messages: [
      { ...anchorMsg, is_root: true },
      msg({ post_id: 'p-r1', message: 'eerste antwoord' }),
      msg({ post_id: 'p-r2', message: 'tweede antwoord' }),
    ],
    current_user: {
      user_id: 'u-me',
      display_name: 'Ik',
      username: 'me',
      avatar_version: 0,
      mine: true,
    },
    ...over,
  };
}

function mountView(
  queryClient = new QueryClient(),
  attachTo?: HTMLElement,
  extraProps: {
    hasThread?: boolean;
    demo?: { channel: ThreadMessage[]; thread: NestableThread };
    mode?: 'channel' | 'thread';
  } = {},
) {
  return mount(ChannelContextView, {
    props: {
      cardId: 'card-1',
      accountId: 'acct-1',
      channelId: 'c1',
      permalink: null,
      ...extraProps,
    },
    global: { plugins: [[VueQueryPlugin, { queryClient }]] },
    attachTo,
  });
}

function buttonWith(w: ReturnType<typeof mountView>, text: string) {
  return w.findAll('button').find((b) => b.text().includes(text));
}

/** The panel's failure state is an nldd-banner, so its message is an attribute
 *  on a stubbed custom element rather than text in the DOM. */
function failureText(w: ReturnType<typeof mountView>): string {
  return w.find('nldd-banner').attributes('text') ?? '';
}

/** Same for the loading state: nldd-activity-indicator renders its own label,
 *  so the copy is an attribute rather than text in the DOM. */
function loadingText(w: ReturnType<typeof mountView>): string {
  return w.find('nldd-activity-indicator').attributes('text') ?? '';
}

function retryButton(w: ReturnType<typeof mountView>) {
  return w.find('nldd-button[text="Opnieuw proberen"]');
}

/** The message rows only: the group wrapper and the collapse row are <li> too. */
function messageRows(w: ReturnType<typeof mountView>) {
  return w.findAllComponents(MessageItem);
}

function windowEl(w: ReturnType<typeof mountView>): HTMLElement {
  return w.get('[aria-label="Berichten rond het bewaarde bericht"]').element as HTMLElement;
}

/** A scrollport happy-dom will report as scrollable; it has no layout of its own. */
function scrollport(scrollHeight = 2000, clientHeight = 700): HTMLElement {
  const el = document.createElement('div');
  el.style.overflowY = 'auto';
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true });
  document.body.appendChild(el);
  return el;
}

/** Move the saved message down by `drift` px when the next page arrives. */
function driftAnchor(w: ReturnType<typeof mountView>, from: number, to: number): void {
  const anchor = windowEl(w).querySelector('li[data-saved="true"]') as HTMLElement;
  let top = from;
  anchor.getBoundingClientRect = () => ({ top }) as DOMRect;
  fetchPreviousPage.mockImplementation(async () => {
    top = to;
  });
}

/** useThread takes getters; assert the values they resolve to, not the functions. */
function expectUseThreadCalledWith(cardId: string, enabled: boolean): void {
  expect(useThreadSpy).toHaveBeenCalledTimes(1);
  const [cardIdGetter, enabledGetter] = useThreadSpy.mock.calls[0];
  expect(cardIdGetter()).toBe(cardId);
  expect(enabledGetter()).toBe(enabled);
}

beforeEach(() => {
  vi.clearAllMocks();
  stub = null;
  threadStub = null;
  t.data = null;
  t.isLoading = false;
  t.isError = false;
  t.isPaused = false;
  q.pages = [page()];
  q.isLoading = false;
  q.isError = false;
  q.isPaused = false;
  q.hasPreviousPage = true;
  q.hasNextPage = false;
  q.isFetchingPreviousPage = false;
  q.isFetchingNextPage = false;
  openedThreads.threads.clear();
  openedThreads.pending.clear();
  openedThreads.failed.clear();
  openedThreads.refetching.clear();
});

afterEach(() => {
  document.body.replaceChildren();
});

describe('ChannelContextView', () => {
  it('renders the messages in time order with the anchor marked', () => {
    const w = mountView();
    expect(w.text()).toContain('zal ik ze intrekken?');
    const saved = w.findAll('li[data-saved="true"]');
    expect(saved).toHaveLength(1);
    expect(saved[0].text()).toContain('Sam Bakker');
    const bodies = w.findAll('li').map((li) => li.text());
    expect(bodies[0]).toContain('zal ik ze intrekken?');
    expect(bodies[1]).toContain('akkoord');
  });

  it('merges pages in time order and drops a post that two pages share', () => {
    const earlier = msg({
      post_id: 'p-b2',
      message: 'eerste',
      posted_at: '2026-07-14T08:01:00+00:00',
    });
    const shared = msg({ post_id: 'p-b1', message: 'tweede' });
    q.pages = [page({ messages: [earlier, shared] }), page({ messages: [shared, anchorMsg] })];
    const w = mountView();
    const texts = w.findAll('li').map((li) => li.text());
    expect(texts).toHaveLength(3);
    expect(texts[0]).toContain('eerste');
    expect(texts[1]).toContain('tweede');
    expect(texts[2]).toContain('akkoord');
  });

  it('offers only the direction that has more messages', () => {
    const w = mountView();
    const labels = w.findAll('button').map((b) => b.text());
    expect(labels.some((l) => l.includes('eerdere'))).toBe(true);
    expect(labels.some((l) => l.includes('latere'))).toBe(false);
  });

  it('loads the previous page on click', async () => {
    const w = mountView();
    await buttonWith(w, 'eerdere')!.trigger('click');
    expect(fetchPreviousPage).toHaveBeenCalled();
  });

  it('loads the next page on click when there are later messages', async () => {
    q.hasNextPage = true;
    const w = mountView();
    await buttonWith(w, 'latere')!.trigger('click');
    expect(fetchNextPage).toHaveBeenCalled();
  });

  // scrollIntoView scrolls every scrollable ancestor, and overflow:hidden only
  // stops the user from scrolling: it drags nldd-window's .window along and the
  // modal header ends up outside the box for good.
  it('centres the saved message on the scrollport, without scrollIntoView', async () => {
    const host = scrollport();
    host.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
    const w = mountView(new QueryClient(), host);
    const anchor = w.get('li[data-saved="true"]').element as HTMLElement;
    anchor.getBoundingClientRect = () => ({ top: 1000, height: 100 }) as DOMRect;

    await flushPromises();

    // 1000 - 100 puts the anchor at the scrollport's top edge; half the
    // remaining 600px of scrollport centres it.
    expect(host.scrollTop).toBe(600);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  // A refetch replays the chain from pages[0]; after paging backwards that page
  // cannot describe its forward side, so everything after it is dropped.
  it('offers no refresh once the window is loaded', () => {
    const w = mountView();
    expect(w.text()).not.toMatch(/opnieuw|ververs|vernieuw/i);
    expect(refetch).not.toHaveBeenCalled();
  });

  it('keeps the window on screen when loading one more page fails', () => {
    q.isError = true;
    const w = mountView();
    expect(w.text()).toContain('akkoord');
    expect(buttonWith(w, 'eerdere')).toBeDefined();
    expect(w.text()).toContain('mislukt');
  });

  it('offers a retry only when there is nothing to show', async () => {
    q.isError = true;
    q.pages = null;
    const w = mountView();
    expect(failureText(w)).toContain('niet beschikbaar');
    await retryButton(w).trigger('click');
    expect(refetch).toHaveBeenCalled();
  });

  it('shows a loading state while the first window is fetched', () => {
    q.pages = null;
    q.isLoading = true;
    const w = mountView();
    expect(loadingText(w)).toContain('Berichten laden');
    // The indicator's own 1000ms anti-flash delay collapses its host to 0 until
    // it passes. Without the reserved height the panel jumps a second time.
    expect(w.find('nldd-activity-indicator').classes().join(' ')).toContain('loader');
  });

  // The modal hides its own copy of the message on this signal, so a panel that
  // says "yes" too early blanks the message the reader came for.
  it('reports that it carries the saved message only once it has rows', () => {
    q.pages = null;
    q.isLoading = true;
    const w = mountView();
    expect(w.emitted('showsSavedMessage')?.at(-1)).toEqual([false]);
  });

  it('reports that it carries the saved message when the window has landed', () => {
    const w = mountView();
    expect(messageRows(w).length).toBeGreaterThan(0);
    expect(w.emitted('showsSavedMessage')?.at(-1)).toEqual([true]);
  });

  it('takes the report back when it unmounts', async () => {
    const w = mountView();
    expect(w.emitted('showsSavedMessage')?.at(-1)).toEqual([true]);
    w.unmount();
    expect(w.emitted('showsSavedMessage')?.at(-1)).toEqual([false]);
  });

  it('keeps reporting false on a window that came back empty', () => {
    q.pages = [page({ messages: [] })];
    const w = mountView();
    expect(w.emitted('showsSavedMessage')?.at(-1)).toEqual([false]);
  });

  it('reads an empty window as empty, not as a failure', () => {
    q.pages = [page({ messages: [] })];
    const w = mountView();
    expect(w.text()).toContain('Geen eerdere of latere berichten gevonden');
    expect(w.find('nldd-banner').exists()).toBe(false);
    expect(w.findAll('button')).toHaveLength(0);
  });

  // Offline, TanStack pauses the fetch: pending but not fetching, so isLoading
  // is false as well. Reading that as "empty" states something about the
  // channel that is really about the connection.
  it('names the connection, not the channel, when the first load is paused', () => {
    q.pages = null;
    q.isPaused = true;
    const w = mountView();
    expect(w.text()).toContain('Geen verbinding');
    expect(w.text()).not.toContain('Geen eerdere of latere berichten gevonden');
    expect(w.find('nldd-activity-indicator').exists()).toBe(false);
  });

  it('keeps the window on screen when a later page pauses', () => {
    q.isPaused = true;
    const w = mountView();
    expect(w.text()).toContain('akkoord');
    expect(w.text()).not.toContain('Geen verbinding');
  });

  // Disabling the focused element blurs it to <body>, out of the modal's tab
  // order, on every activation.
  it('keeps the load-more button focusable while its page is in flight', async () => {
    q.isFetchingPreviousPage = true;
    const w = mountView();
    const btn = buttonWith(w, 'Eerdere berichten laden')!;
    expect(btn.attributes('disabled')).toBeUndefined();
    expect(btn.attributes('aria-busy')).toBe('true');
    await btn.trigger('click');
    expect(fetchPreviousPage).not.toHaveBeenCalled();
  });

  it('moves focus into the window when the button it activated disappears', async () => {
    const host = scrollport();
    const w = mountView(new QueryClient(), host);
    const btn = buttonWith(w, 'eerdere')!.element as HTMLButtonElement;
    btn.focus();
    expect(document.activeElement).toBe(btn);

    fetchPreviousPage.mockImplementation(async () => {
      stub!.data.value = { pages: [page({ messages: [msg({ post_id: 'p-b0', message: 'ouder' })] }), page()] };
      stub!.hasPreviousPage.value = false;
    });
    await btn.click();
    await flushPromises();

    expect(buttonWith(w, 'eerdere')).toBeUndefined();
    expect(document.activeElement).toBe(windowEl(w));
  });

  it('announces what was loaded, and that the channel start is reached', async () => {
    const host = scrollport();
    const w = mountView(new QueryClient(), host);
    fetchPreviousPage.mockImplementation(async () => {
      stub!.data.value = { pages: [page({ messages: [msg({ post_id: 'p-b0', message: 'ouder' })] }), page()] };
      stub!.hasPreviousPage.value = false;
    });
    await buttonWith(w, 'eerdere')!.trigger('click');
    await flushPromises();
    expect(w.get('[aria-live="polite"]').text()).toBe(
      '1 eerder bericht geladen, 3 in beeld. Begin van het kanaal bereikt.',
    );
  });

  // has_more is one page optimistic server-side (a full page means "probably
  // more"), so a channel whose remainder is an exact multiple of the page size
  // offers one last click that returns nothing - and that click is the one that
  // takes the button away.
  it('announces the end of the channel when the last click loads nothing', async () => {
    const host = scrollport();
    const w = mountView(new QueryClient(), host);
    fetchPreviousPage.mockImplementation(async () => {
      stub!.data.value = { pages: [page({ messages: [] }), page()] };
      stub!.hasPreviousPage.value = false;
    });
    await buttonWith(w, 'eerdere')!.trigger('click');
    await flushPromises();
    expect(buttonWith(w, 'eerdere')).toBeUndefined();
    expect(w.get('[aria-live="polite"]').text()).toBe('Begin van het kanaal bereikt.');
  });

  it('announces the same for an empty last page downwards', async () => {
    q.hasNextPage = true;
    const host = scrollport();
    const w = mountView(new QueryClient(), host);
    fetchNextPage.mockImplementation(async () => {
      stub!.data.value = { pages: [page(), page({ messages: [] })] };
      stub!.hasNextPage.value = false;
    });
    await buttonWith(w, 'latere')!.trigger('click');
    await flushPromises();
    expect(w.get('[aria-live="polite"]').text()).toBe('Einde van het kanaal bereikt.');
  });

  // The reading position is set after the first render: centring the anchor
  // moves the scrollport itself, so a baseline from before mount is not one.
  it('holds the reading position by the drift it measures on the scrollport', async () => {
    const host = scrollport();
    const w = mountView(new QueryClient(), host);
    await flushPromises();
    host.scrollTop = 500;
    driftAnchor(w, 100, 300);

    await buttonWith(w, 'eerdere')!.trigger('click');
    await flushPromises();

    expect(host.scrollTop).toBe(700);
  });

  it('compensates on the window itself once the window is the scrollport', async () => {
    const host = scrollport();
    const w = mountView(new QueryClient(), host);
    const win = windowEl(w);
    win.style.overflowY = 'auto';
    Object.defineProperty(win, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(win, 'clientHeight', { value: 700, configurable: true });
    await flushPromises();
    host.scrollTop = 500;
    win.scrollTop = 100;
    driftAnchor(w, 100, 300);

    await buttonWith(w, 'eerdere')!.trigger('click');
    await flushPromises();

    expect(win.scrollTop).toBe(300);
    expect(host.scrollTop).toBe(500);
  });

  // The window is for the channel: the thread is placed in it, not unfolded.
  it('folds the replies of a saved root behind one row', () => {
    t.data = threadResponse();
    const w = mountView(new QueryClient(), undefined, { hasThread: true });
    expect(messageRows(w)).toHaveLength(2);
    expect(w.text()).not.toContain('eerste antwoord');
    expect(buttonWith(w, '2 antwoorden')).toBeDefined();
  });

  it('nests the replies under the root post they belong to once the row is opened', async () => {
    t.data = threadResponse();
    const w = mountView(new QueryClient(), undefined, { hasThread: true });
    const row = buttonWith(w, '2 antwoorden')!;
    expect(row.attributes('aria-expanded')).toBe('false');
    await row.trigger('click');

    const items = messageRows(w);
    expect(items.map((li) => li.text().includes('antwoord'))).toEqual([false, false, true, true]);
    expect(items.map((li) => li.attributes('data-indented'))).toEqual([
      undefined,
      undefined,
      'true',
      'true',
    ]);
    expect(buttonWith(w, '2 antwoorden')!.attributes('aria-expanded')).toBe('true');
  });

  it('folds the thread back up on a second click', async () => {
    t.data = threadResponse();
    const w = mountView(new QueryClient(), undefined, { hasThread: true });
    await buttonWith(w, '2 antwoorden')!.trigger('click');
    await buttonWith(w, '2 antwoorden')!.trigger('click');
    expect(messageRows(w)).toHaveLength(2);
    expect(w.text()).not.toContain('eerste antwoord');
  });

  // The caret points where the action takes the replies, matching the verb in
  // the label: down to bring them in, up to fold them away.
  it('turns the caret up once the thread is open', async () => {
    t.data = threadResponse();
    const w = mountView(new QueryClient(), undefined, { hasThread: true });
    const caret = () => buttonWith(w, '2 antwoorden')!.get('nldd-icon').attributes('name');
    expect(caret()).toBe('chevron-down-small');
    await buttonWith(w, '2 antwoorden')!.trigger('click');
    expect(caret()).toBe('chevron-up-small');
  });

  // The endpoint appends the saved post to the window whatever it is, so a
  // saved reply arrives from the window and from the thread.
  it('renders a saved reply once, nested, and counts the rest as "andere"', () => {
    t.data = threadResponse({
      root_post_id: 'p-b1',
      messages: [
        msg({ post_id: 'p-b1', is_root: true }),
        msg({ post_id: 'p-r1', message: 'eerste antwoord' }),
        { ...anchorMsg },
      ],
    });
    const w = mountView(new QueryClient(), undefined, { hasThread: true });
    const items = messageRows(w);
    expect(items).toHaveLength(2);
    expect(w.findAll('li[data-saved="true"]')).toHaveLength(1);
    expect(items[1].text()).toContain('akkoord');
    expect(items[0].attributes('data-indented')).toBeUndefined();
    expect(items[1].attributes('data-indented')).toBe('true');
    expect(buttonWith(w, '1 ander antwoord')).toBeDefined();
  });

  it('leaves the window flat for a card that has no thread', () => {
    t.data = threadResponse();
    const w = mountView();
    expect(w.findAll('li')).toHaveLength(2);
    expect(w.text()).not.toContain('antwoord');
    expectUseThreadCalledWith('card-1', false);
  });

  it('keeps the window on screen when the thread fails, and says so', () => {
    t.isError = true;
    const w = mountView(new QueryClient(), undefined, { hasThread: true });
    expect(w.findAll('li')).toHaveLength(2);
    expect(w.text()).toContain('akkoord');
    expect(w.text()).toContain('antwoorden op dit bericht konden niet worden geladen');
  });

  it('says nothing about a thread the card does not have', () => {
    t.isError = true;
    const w = mountView();
    expect(w.text()).not.toContain('konden niet worden geladen');
  });

  // The window resolves first as a rule, and the thread lands in a group of its
  // own: the anchor is a new node in a new parent, and it has moved down the
  // list. Centring once, on the window alone, leaves it off centre.
  it('re-centres the saved message when the thread lands after the window', async () => {
    const host = scrollport();
    host.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
    // On the prototype, filtered by the marker: the anchor element itself is
    // replaced when the thread arrives, which takes an own-property stub with it.
    const realRect = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this instanceof HTMLElement && this.dataset.saved === 'true') {
        return { top: 1000, height: 100 } as DOMRect;
      }
      return realRect.call(this);
    });
    const w = mountView(new QueryClient(), host, { hasThread: true });
    await flushPromises();
    expect(host.scrollTop).toBe(600);

    host.scrollTop = 0;
    threadStub!.data.value = threadResponse();
    await flushPromises();

    expect(host.scrollTop).toBe(600);
    expect(w.get('li[data-saved="true"]').text()).toContain('akkoord');
  });

  // The tour's demo card is no Mattermost post, so both endpoints would 404 on
  // it. It is nested and folded by the same code, so the tour shows the real thing.
  it('nests the demo channel it is handed without fetching anything', async () => {
    q.pages = null;
    const root = msg({ post_id: 'p-demo', message: 'voorbeeld', is_saved: true, is_root: true });
    const demo = {
      channel: [root, msg({ post_id: 'p-demo-later', message: 'daarna in het kanaal' })],
      thread: {
        root_post_id: 'p-demo',
        messages: [root, msg({ post_id: 'p-demo-1', message: 'antwoord erop' })],
      },
    };
    const w = mountView(new QueryClient(), undefined, { demo });

    expect(messageRows(w)).toHaveLength(2);
    expect(w.text()).not.toContain('antwoord erop');
    expect(w.text()).not.toContain('Geen eerdere of latere berichten gevonden');
    expect(contextEnabledSpy).toHaveBeenCalledWith(false);
    expectUseThreadCalledWith('card-1', false);

    await buttonWith(w, '1 antwoord')!.trigger('click');
    expect(w.text()).toContain('antwoord erop');
    // Opening the demo's own group must not read as a foreign root: the demo
    // card is no Mattermost post, so that fetch is a 422 nobody sees.
    const [, postIds] = postThreadIdsSpy.mock.calls[0];
    expect(postIds()).toEqual([]);
  });

  describe('a root that is not the card own', () => {
    const neighbour = msg({ post_id: 'p-b1', reply_count: 2, message: 'wie pakt dit op?' });
    const neighbourThread = (): ThreadResponse =>
      threadResponse({
        root_post_id: 'p-b1',
        saved_post_id: '',
        messages: [
          { ...neighbour, is_root: true },
          msg({ post_id: 'p-b1-r1', message: 'ik doe het' }),
          msg({ post_id: 'p-b1-r2', message: 'dank je' }),
        ],
      });

    beforeEach(() => {
      q.pages = [page({ messages: [neighbour, anchorMsg] })];
    });

    it('shows how many replies it has', () => {
      const w = mountView();
      expect(buttonWith(w, 'Toon 2 antwoorden')).toBeDefined();
    });

    it('asks for that thread once the row is opened, under this card', async () => {
      const w = mountView();
      await buttonWith(w, 'Toon 2 antwoorden')!.trigger('click');
      const [cardId, postIds] = postThreadIdsSpy.mock.calls[0];
      expect(cardId()).toBe('card-1');
      expect(postIds()).toEqual(['p-b1']);
    });

    it('shows the replies indented once they arrive', async () => {
      openedThreads.threads.set('p-b1', neighbourThread());
      const w = mountView();
      await buttonWith(w, 'Toon 2 antwoorden')!.trigger('click');

      const items = messageRows(w);
      expect(items.map((li) => li.attributes('data-indented'))).toEqual([
        undefined,
        'true',
        'true',
        undefined,
      ]);
      expect(buttonWith(w, 'Verberg 2 antwoorden')).toBeDefined();
    });

    it('says so while the thread is on its way', async () => {
      openedThreads.pending.add('p-b1');
      const w = mountView();
      await buttonWith(w, 'Toon 2 antwoorden')!.trigger('click');

      const row = buttonWith(w, 'Antwoorden laden...')!;
      expect(row.attributes('aria-busy')).toBe('true');
      expect(row.attributes('aria-expanded')).toBe('true');
    });

    it('offers a retry when the thread fails, without folding back up', async () => {
      openedThreads.failed.add('p-b1');
      const qc = new QueryClient();
      const refetchQueries = vi.spyOn(qc, 'refetchQueries').mockResolvedValue(undefined);
      const w = mountView(qc);
      await buttonWith(w, 'Toon 2 antwoorden')!.trigger('click');

      expect(w.text()).toContain('De antwoorden op dit bericht konden niet worden geladen.');
      const row = buttonWith(w, 'Opnieuw proberen')!;
      // The row is a retry, not a disclosure: it says nothing about expansion
      // and its icon points nowhere.
      expect(row.attributes('aria-expanded')).toBeUndefined();
      expect(row.get('nldd-icon').attributes('name')).toBe('arrow-clockwise');

      await row.trigger('click');
      expect(refetchQueries).toHaveBeenCalledWith({ queryKey: qk.postThread('card-1', 'p-b1') });
      expect(buttonWith(w, 'Opnieuw proberen')).toBeDefined();
    });

    // A failed query keeps isError while it refetches, so only isFetching tells
    // the reader the retry they just clicked is running.
    it('says it is working while a failed thread retries', async () => {
      openedThreads.failed.add('p-b1');
      openedThreads.refetching.add('p-b1');
      const w = mountView();
      await buttonWith(w, 'Toon 2 antwoorden')!.trigger('click');

      const row = buttonWith(w, 'Antwoorden laden...')!;
      expect(row).toBeDefined();
      expect(row.attributes('aria-busy')).toBe('true');
    });

    it('keeps two threads open at the same time', async () => {
      const other = msg({ post_id: 'p-b2', reply_count: 1, message: 'en dit dan?' });
      q.pages = [page({ messages: [neighbour, other, anchorMsg] })];
      openedThreads.threads.set('p-b1', neighbourThread());
      openedThreads.threads.set(
        'p-b2',
        threadResponse({
          root_post_id: 'p-b2',
          saved_post_id: '',
          messages: [{ ...other, is_root: true }, msg({ post_id: 'p-b2-r1', message: 'ik kijk' })],
        }),
      );
      const w = mountView();
      await buttonWith(w, 'Toon 2 antwoorden')!.trigger('click');
      await buttonWith(w, 'Toon 1 antwoord')!.trigger('click');

      expect(w.text()).toContain('ik doe het');
      expect(w.text()).toContain('ik kijk');
    });

    it('leaves a root without replies alone', () => {
      q.pages = [page({ messages: [msg({ post_id: 'p-b1' }), anchorMsg] })];
      const w = mountView();
      expect(buttonWith(w, 'antwoorden')).toBeUndefined();
    });
  });

  describe('thread mode', () => {
    // The panel is opened from a card whose window may still be cached from the
    // other panel, so "does not fetch" is not enough: it must not render it.
    it('renders the thread alone and never asks for the channel window', () => {
      t.data = threadResponse();
      q.isError = true;
      const w = mountView(new QueryClient(), undefined, { mode: 'thread' });

      expect(contextEnabledSpy).toHaveBeenCalledWith(false);
      expectUseThreadCalledWith('card-1', true);
      // The window's own messages are not on screen, and neither is its chrome.
      expect(w.text()).not.toContain('zal ik ze intrekken?');
      expect(buttonWith(w, 'eerdere')).toBeUndefined();
      expect(w.text()).not.toContain('Meer berichten laden is mislukt');
      expect(w.get('[aria-label="Thread-berichten"]')).toBeDefined();
    });

    // Nothing is folded here: the thread is the whole panel.
    it('indents the replies under the root, and folds nothing away', () => {
      t.data = threadResponse();
      const w = mountView(new QueryClient(), undefined, { mode: 'thread' });
      const items = messageRows(w);
      expect(items).toHaveLength(3);
      expect(items.map((li) => li.attributes('data-indented'))).toEqual([
        undefined,
        'true',
        'true',
      ]);
      expect(w.findAll('li[data-saved="true"]')).toHaveLength(1);
      expect(buttonWith(w, 'antwoorden')).toBeUndefined();
    });

    it('names the thread while it loads', () => {
      t.isLoading = true;
      const w = mountView(new QueryClient(), undefined, { mode: 'thread' });
      expect(loadingText(w)).toContain('Thread laden');
      expect(loadingText(w)).not.toContain('Berichten laden');
    });

    // Swapping panels mounts the new one first: dropping the shared key on the
    // way out cancels the window the channel panel has just started fetching.
    it('leaves the cached window alone on unmount', () => {
      const qc = new QueryClient();
      qc.setQueryData(qk.context('card-1'), { pages: [page()], pageParams: [] });
      mountView(qc, undefined, { mode: 'thread' }).unmount();
      expect(qc.getQueryData(qk.context('card-1'))).toBeDefined();
    });

    it('retries the thread, not the window, when it fails', async () => {
      t.isError = true;
      const w = mountView(new QueryClient(), undefined, { mode: 'thread' });
      expect(failureText(w)).toContain('Thread niet beschikbaar');
      await retryButton(w).trigger('click');
      expect(refetchThread).toHaveBeenCalled();
      expect(refetch).not.toHaveBeenCalled();
    });
  });

  it('drops the cached window on unmount', () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.context('card-1'), { pages: [page()], pageParams: [] });
    const w = mountView(qc);
    expect(qc.getQueryData(qk.context('card-1'))).toBeDefined();
    w.unmount();
    expect(qc.getQueryData(qk.context('card-1'))).toBeUndefined();
  });
});

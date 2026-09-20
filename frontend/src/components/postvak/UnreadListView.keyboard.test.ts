/**
 * Keyboard navigation through the Postvak. One flat walk down the page: a row,
 * everything an open row shows, then the next row. The message list is stubbed
 * - what is under test is which unit the arrows land on, not how the stream is
 * assembled.
 */
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import type { PostvakRowData, UnreadState } from '../../api/unread';
import { setShortcutsEnabled } from '../../lib/shortcuts';

vi.mock('./UnreadMessageList.vue', () => ({
  default: {
    name: 'UnreadMessageListStub',
    props: { row: { type: Object, required: true } },
    template: `<div>
      <ul>
        <li
          v-for="id in [row.channel_id + '-m1', row.channel_id + '-m2']"
          :key="id"
          :data-nav-id="id"
          :data-post-id="id"
          tabindex="-1"
        >{{ id }}</li>
      </ul>
      <button :data-nav-id="row.channel_id + '-done'" data-testid="done-here">Tot hier gelezen</button>
    </div>`,
  },
}));

const UnreadListView = (await import('./UnreadListView.vue')).default;

function state(rows: PostvakRowData[]): UnreadState {
  return {
    rows,
    hasNoAccount: false,
    accounts: [{ id: 'a1', label: 'Rijksoverheid' }],
    isLoading: false,
    isAllFailed: false,
    accountErrors: [],
    refetch: vi.fn(),
  };
}

function makeRow(channelId: string, displayName: string): PostvakRowData {
  return {
    channel_id: channelId,
    channel_type: 'O',
    display_name: displayName,
    team_id: 't1',
    unread_count: 2,
    mention_count: 0,
    muted: false,
    threads: [],
    priority: 'top',
    priority_source: 'default',
    participant_ids: [],
    last_activity_at: 1000,
    accountId: 'a1',
  };
}

const rows = [makeRow('c1', 'algemeen'), makeRow('c2', 'random')];

function mountView() {
  return mount(UnreadListView, {
    props: {
      unread: state(rows),
      rows,
      emptyText: 'Niets ongelezen',
      emptySupportingText: '',
      accessibleLabel: 'Postvak',
    },
    attachTo: document.body,
    global: { plugins: [[VueQueryPlugin, { queryClient: new QueryClient() }]] },
  });
}

type View = ReturnType<typeof mountView>;

/** The row's own focus target, the one the arrows hand focus to. */
function rowHeader(wrapper: View, channelId: string): HTMLElement {
  const row = wrapper.element.querySelector<HTMLElement>(`[data-nav-id="a1-${channelId}"]`);
  expect(row, `row ${channelId}`).toBeTruthy();
  return row!.querySelector<HTMLElement>('button')!;
}

function press(key: string): void {
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

function focusedNavId(): string | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement)) return null;
  return el.closest('[data-nav-id]')?.getAttribute('data-nav-id') ?? null;
}

/** Opens the first row the way a click does, then puts focus back on it. */
async function openFirstRow(wrapper: View): Promise<void> {
  const header = rowHeader(wrapper, 'c1');
  header.focus();
  header.click();
  await nextTick();
  header.focus();
}

beforeEach(() => {
  setShortcutsEnabled(true);
  document.body.replaceChildren();
});

describe('walking an open row with j', () => {
  it('goes into the messages rather than past them', async () => {
    const wrapper = mountView();
    await openFirstRow(wrapper);

    press('j');
    await nextTick();

    expect(focusedNavId()).toBe('c1-m1');
    wrapper.unmount();
  });

  it('reaches "Tot hier gelezen" after the last message, then the next row', async () => {
    const wrapper = mountView();
    await openFirstRow(wrapper);

    press('j');
    await nextTick();
    press('j');
    await nextTick();
    expect(focusedNavId()).toBe('c1-m2');

    press('j');
    await nextTick();
    expect(focusedNavId()).toBe('c1-done');

    press('j');
    await nextTick();
    expect(focusedNavId()).toBe('a1-c2');
    wrapper.unmount();
  });

  it('k comes back into the row above at its last unit, not at its header', async () => {
    const wrapper = mountView();
    await openFirstRow(wrapper);
    // Walk out of the row the long way, so the return trip is the assertion.
    for (let i = 0; i < 4; i++) {
      press('j');
      await nextTick();
    }
    expect(focusedNavId()).toBe('a1-c2');

    press('k');
    await nextTick();

    expect(focusedNavId()).toBe('c1-done');
    wrapper.unmount();
  });

  it('skips the contents of a row that is closed', async () => {
    const wrapper = mountView();
    rowHeader(wrapper, 'c1').focus();

    press('j');
    await nextTick();

    expect(focusedNavId()).toBe('a1-c2');
    wrapper.unmount();
  });
});

describe('the arrow shortcuts past a row', () => {
  it('ArrowRight opens a closed row and jumps to its first message', async () => {
    const wrapper = mountView();
    rowHeader(wrapper, 'c1').focus();

    press('ArrowRight');
    await nextTick();
    await nextTick();

    expect(focusedNavId()).toBe('c1-m1');
    wrapper.unmount();
  });

  it('ArrowLeft returns to the row header from anywhere inside it', async () => {
    const wrapper = mountView();
    await openFirstRow(wrapper);
    press('j');
    await nextTick();
    press('j');
    await nextTick();
    expect(focusedNavId()).toBe('c1-m2');

    press('ArrowLeft');
    await nextTick();

    expect(focusedNavId()).toBe('a1-c1');
    expect(document.activeElement?.tagName).toBe('BUTTON');
    wrapper.unmount();
  });

  it('keeps the messages out of the Tab order', async () => {
    const wrapper = mountView();
    await openFirstRow(wrapper);

    const message = wrapper.element.querySelector('[data-post-id="c1-m1"]');
    expect(message?.getAttribute('tabindex')).toBe('-1');
    wrapper.unmount();
  });
});

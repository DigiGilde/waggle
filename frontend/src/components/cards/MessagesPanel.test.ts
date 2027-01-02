import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vue-router', () => ({
  useRouter: () => ({ resolve: (to: string) => ({ href: to }) }),
}));
vi.mock('../../composables/useStepUp', () => ({ useStepUp: () => vi.fn() }));
const center = vi.hoisted(() => vi.fn());
vi.mock('../../lib/scrollport', async (original) => ({
  ...await original<typeof import('../../lib/scrollport')>(),
  centerInScrollport: center,
  pageView: () => ({ top: 100, bottom: 800 }),
}));

import type { CardContentLookup } from '../../api/cardContent';
import type { Card, CardContent } from '../../types/api';
import MessagesPanel from './MessagesPanel.vue';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);
const cardsOf = (list: string[]) =>
  list.map((id) => ({ id, account_id: 'acc', source_data: { channel_name: 'slug' } })) as Card[];

type Content = Partial<CardContent> | null | undefined;
/** `null` for a message that is gone, `undefined` for one that is not there yet. */
function lookupOf(contentOf: (id: string) => Content = () => ({ message: 'hallo', attachments: [] })) {
  return {
    content: (id: string) => contentOf(id) ?? undefined,
    isMissing: (id: string) => contentOf(id) === null,
    isLoading: true,
  } as unknown as CardContentLookup;
}

function mountPanel(props: Record<string, unknown> = {}) {
  return mount(MessagesPanel, {
    props: {
      title: 'Doe nu',
      cards: cardsOf(ids(3)),
      content: lookupOf(),
      openId: 'c1',
      routeTo: (id: string) => `/b/${id}`,
      hiddenPanels: [],
      ...props,
    },
    attachTo: document.body,
  });
}
type Panel = ReturnType<typeof mountPanel>;

const rows = (panel: Panel) => panel.findAll('nldd-list-item');
const textOf = (panel: Panel, i: number) => rows(panel)[i].get('nldd-text-cell').attributes();

enableAutoUnmount(afterEach);

describe('MessagesPanel', () => {
  let boxTop: number;
  beforeEach(() => {
    vi.clearAllMocks();
    boxTop = 200;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(() => ({ top: boxTop, bottom: boxTop + 80 }) as DOMRect);
  });
  afterEach(() => vi.restoreAllMocks());

  it('links to each message, and marks the one that is open', () => {
    const panel = mountPanel();
    expect(rows(panel).map((row) => row.attributes('href'))).toEqual(['/b/c0', '/b/c1', '/b/c2']);
    expect(rows(panel).map((row) => row.attributes('current') !== undefined)).toEqual([false, true, false]);
  });

  it('says who wrote it, where, and how it starts', () => {
    const panel = mountPanel({
      content: lookupOf((id) => ({
        c0: { author_display_name: 'Noor', channel_type: 'O', channel_display_name: 'Koffiehoek', message: '**Zin** in?', attachments: [] },
        c1: { author_username: 'sam', channel_type: 'D', channel_display_name: 'noor__sam', message: '', attachments: [{ id: 'f', name: 'plan.pdf' }] },
        c2: null,
      } as Record<string, Content>)[id]),
    });
    expect(textOf(panel, 0)).toMatchObject({ overline: 'Koffiehoek', text: 'Noor', 'supporting-text': 'Zin in?' });
    expect(textOf(panel, 1)).toMatchObject({ overline: 'Direct bericht', text: 'sam', 'supporting-text': 'plan.pdf' });
    expect(textOf(panel, 2)).toMatchObject({
      overline: 'slug', text: 'Bericht', 'supporting-text': 'Niet meer beschikbaar in Mattermost',
    });
  });

  it('goes to another one on a plain click, and leaves another click to the browser', async () => {
    const panel = mountPanel();
    await rows(panel)[2].trigger('click', { metaKey: true });
    expect(panel.emitted('pick')).toBeUndefined();
    await rows(panel)[2].trigger('click');
    // The one that is open stays as it is.
    await rows(panel)[1].trigger('click');
    expect(panel.emitted('pick')).toEqual([['c2']]);
  });

  it('says what the list is narrowed down to', () => {
    const supporting = (query: string) =>
      mountPanel({ query }).getComponent({ name: 'SidePanel' }).props('supportingText');
    expect(supporting('notaris')).toBe('Gezocht op "notaris"');
    expect(supporting('')).toBeFalsy();
  });

  it('draws a long list in parts, with the message that is open in it', async () => {
    const panel = mountPanel({ cards: cardsOf(ids(250)), openId: 'c120' });
    await flushPromises();
    expect(rows(panel)).toHaveLength(200);
    await panel.get('nldd-button[text="Toon meer"]').trigger('click');
    expect(rows(panel)).toHaveLength(250);
    expect(panel.find('nldd-button[text="Toon meer"]').exists()).toBe(false);
  });

  it('brings the open one into view when it is not, also after going to the next', async () => {
    const panel = mountPanel();
    await vi.waitFor(() => expect(HTMLElement.prototype.getBoundingClientRect).toHaveBeenCalled());
    expect(center).not.toHaveBeenCalled();

    boxTop = 760;
    await panel.setProps({ openId: 'c2' });
    await vi.waitFor(() => expect(center).toHaveBeenCalledExactlyOnceWith(rows(panel)[2].element));
  });
});

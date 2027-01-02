import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, ref, shallowRef } from 'vue';

const stepUp = vi.hoisted(() => vi.fn());
vi.mock('../../composables/useStepUp', () => ({ useStepUp: () => stepUp }));
const desktopApp = ref(false);
vi.mock('../../api/hooks', () => ({
  useSettings: () => ({ data: computed(() => ({ open_links_in_desktop_app: desktopApp.value })) }),
}));
vi.mock('../../composables/useAccountBadge', () => ({ useAccountBadge: () => ref(null) }));

const card = shallowRef<Card>();
const state = ref<'ready' | 'loading' | 'failed' | 'not-found'>('ready');
const retry = vi.fn();
vi.mock('../../composables/useCard', () => ({ useCard: () => ({ card, state, retry }) }));
const content = ref<Partial<CardContent>>();
vi.mock('../../api/cardContent', () => ({
  useCardsContent: () => computed(() => ({ content: () => content.value, isMissing: () => false })),
}));
const copyMmLink = vi.hoisted(() => vi.fn());
vi.mock('../../stores/copyLink', () => ({ copyMmLink }));

vi.mock('../PageShell.vue', () => ({
  default: {
    name: 'PageShell',
    props: ['title', 'parent', 'hiddenPanels', 'sheetPanel'],
    template: '<div><slot name="toolbar" /><slot /></div>',
  },
}));
vi.mock('./MmSourceBreadcrumb.vue', () => ({ default: { name: 'MmSourceBreadcrumb', template: '<div />' } }));
vi.mock('./CardDetails.vue', () => ({
  __esModule: true,
  default: {
    name: 'CardDetails',
    props: ['card', 'lookup', 'scheme', 'previous', 'next', 'tourStep'],
    emits: ['step', 'close', 'tourClose'],
    template: '<div><textarea /></div>',
  },
}));

import { PAGE_TITLE_ID } from '../../lib/pageFocus';
import type { Card, CardContent } from '../../types/api';
import CardPage from './CardPage.vue';

const PARENT = { text: 'Backlog', to: { name: 'nog-te-doen' } };
const PERMALINK = 'https://mm.example.com/team/pl/p1';

async function mountPage(props: Record<string, unknown> = {}) {
  const page = mount(CardPage, {
    props: { cardId: 'c1', parent: PARENT, previous: 'c0', next: 'c2', ...props },
    slots: { default: '<p>eronder</p>' },
    attachTo: document.body,
  });
  await vi.dynamicImportSettled();
  return page;
}

enableAutoUnmount(afterEach);

describe('CardPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    desktopApp.value = false;
    state.value = 'ready';
    card.value = { id: 'c1', account_id: 'acc', source_data: { permalink: PERMALINK } } as Card;
    content.value = { author_id: 'u1', author_display_name: 'Noor', posted_at: '2026-04-27T10:00:00Z' };
  });
  afterEach(() => document.body.replaceChildren());

  it('is named after who wrote the message, also before that is known', async () => {
    content.value = undefined;
    const page = await mountPage();
    const title = page.get(`h1#${PAGE_TITLE_ID}`);
    expect(title.text()).toBe('Bericht');
    content.value = { author_username: 'noor' };
    await page.vm.$nextTick();
    expect(title.text()).toBe('Bericht van noor');
    expect(page.getComponent({ name: 'PageShell' }).props()).toMatchObject({
      title: 'Bericht van noor', parent: PARENT,
    });
  });

  // Closing it still goes there: see below.
  it('has no button back to a list that stands beside it', async () => {
    const page = await mountPage({ isBesideList: true });
    expect(page.getComponent({ name: 'PageShell' }).props('parent')).toBeUndefined();
    page.getComponent({ name: 'CardDetails' }).vm.$emit('close');
    expect(stepUp).toHaveBeenCalledExactlyOnceWith(PARENT.to);
  });

  it('opens the message in Mattermost, in the browser or in the app', async () => {
    const page = await mountPage();
    expect(page.get('nldd-icon-button[text="Openen in browser"]').attributes())
      .toMatchObject({ href: PERMALINK, target: '_blank' });
    desktopApp.value = true;
    await page.vm.$nextTick();
    const link = page.get('nldd-icon-button[text="Openen in desktop-app"]');
    expect(link.attributes('href')).toBe('mattermost://mm.example.com/team/pl/p1');
    expect(link.attributes('target')).toBeUndefined();
    await page.get('nldd-icon-button[text="Kopieer link"]').trigger('click');
    expect(copyMmLink).toHaveBeenCalledExactlyOnceWith('mattermost://mm.example.com/team/pl/p1');
  });

  it('has no buttons for a message without a link', async () => {
    card.value = { ...card.value!, source_data: {} } as Card;
    expect((await mountPage()).find('nldd-toolbar').exists()).toBe(false);
  });

  it('passes on where the reader goes, and closes to where they came from', async () => {
    const page = await mountPage({ tourStep: 4 });
    const details = page.getComponent({ name: 'CardDetails' });
    expect(details.props()).toMatchObject({ previous: 'c0', next: 'c2', scheme: 'https', tourStep: 4 });
    details.vm.$emit('step', 'c2');
    details.vm.$emit('tourClose', 'dismissed');
    expect(page.emitted()).toMatchObject({ step: [['c2']], tourClose: [['dismissed']] });
    details.vm.$emit('close');
    expect(stepUp).toHaveBeenCalledExactlyOnceWith(PARENT.to);
  });

  it('says what is wrong when there is no message to show', async () => {
    card.value = undefined;
    state.value = 'loading';
    const page = await mountPage();
    expect(page.get('nldd-activity-indicator').attributes('text')).toBe('Bericht laden...');
    state.value = 'not-found';
    await page.vm.$nextTick();
    expect(page.get('nldd-inline-dialog').attributes('text')).toBe('Dit bericht is niet gevonden.');
    state.value = 'failed';
    await page.vm.$nextTick();
    await page.get('nldd-button[text="Opnieuw proberen"]').trigger('click');
    expect(retry).toHaveBeenCalledOnce();
    // The button to skip the tour, which is there whatever the page shows.
    expect(page.text()).toContain('eronder');
  });

  describe('Escape', () => {
    function press(target: EventTarget, before?: (e: Event) => void) {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, composed: true });
      if (before) target.addEventListener('keydown', before, { once: true });
      target.dispatchEvent(event);
    }

    it('closes the message', async () => {
      await mountPage();
      press(document.body);
      expect(stepUp).toHaveBeenCalledExactlyOnceWith(PARENT.to);
    });

    it('is first for a field, and for what has used it', async () => {
      const page = await mountPage();
      press(page.get('textarea').element);
      press(document.body, (e) => e.preventDefault());
      expect(stepUp).not.toHaveBeenCalled();
    });

    it('is first for what is open over the page', async () => {
      await mountPage();
      const over = document.createElement('div');
      document.body.append(over);
      vi.spyOn(over, 'matches').mockImplementation((selector) => selector === ':popover-open');
      press(over);
      expect(stepUp).not.toHaveBeenCalled();
    });

    it('does nothing once the page is gone', async () => {
      (await mountPage()).unmount();
      press(document.body);
      expect(stepUp).not.toHaveBeenCalled();
    });
  });
});

import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import type { Router } from 'vue-router';

vi.mock('../PageShell.vue', () => ({
  default: { name: 'PageShell', props: ['title', 'parent'], template: '<main><slot /></main>' },
}));

import type { AccountTarget } from '../../api/mmCompose';
import { groupChannels, type ChannelGroup } from '../../lib/channelGroups';
import ChannelsPanel from './ChannelsPanel.vue';
import { channelRouter, GROUP, NOOR, target, targetsState, unreadIn } from './testTargets';

let router: Router;

function groupOf(items: AccountTarget[]): ChannelGroup {
  return groupChannels(items, targetsState().accounts)[0];
}

const many = (count: number) =>
  Array.from({ length: count }, (_, i) => target(`kanaal-${String(i).padStart(3, '0')}`));

/** Keeps the number of rows, as routes/Kanalen.vue does. */
function mountPanel(props: Partial<InstanceType<typeof ChannelsPanel>['$props']> = {}) {
  return mount({
    components: { ChannelsPanel },
    inheritAttrs: false,
    setup: () => ({ limit: ref(100) }),
    template: '<ChannelsPanel v-bind="$attrs" v-model:limit="limit" />',
  }, {
    attrs: {
      group: groupOf([target('algemeen')]),
      state: 'ready',
      unread: unreadIn(),
      namesServer: false,
      isPage: false,
      isOpened: true,
      canHide: false,
      hiddenPanels: [],
      ...props,
    },
    attachTo: document.body,
    global: { plugins: [router] },
  });
}

type Panel = ReturnType<typeof mountPanel>;

const rows = (panel: Panel) => panel.findAll('nldd-list-item');
const names = (panel: Panel) => panel.findAll('nldd-text-cell').map((cell) => cell.attributes('text'));
const more = (panel: Panel) => panel.find('nldd-button[text="Toon meer"]');
const twoFrames = async () => {
  for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
};

enableAutoUnmount(afterEach);

describe('ChannelsPanel', () => {
  beforeEach(() => {
    router = channelRouter();
  });
  afterEach(() => vi.restoreAllMocks());

  it('lists the channels of a team by name, as links', () => {
    const panel = mountPanel({ group: groupOf([target('random'), target('algemeen')]) });
    expect(panel.get('nldd-page').attributes('slot')).toBe('secondary-sidebar');
    expect(panel.get('nldd-top-title-bar').attributes('text')).toBe('Digitale Overheid');
    expect(panel.get('nldd-list').attributes('accessible-label')).toBe('Digitale Overheid');
    expect(names(panel)).toEqual(['algemeen', 'random']);
    expect(rows(panel).map((row) => row.attributes('href'))).toEqual(['/kanalen/a1/algemeen', '/kanalen/a1/random']);
    expect(more(panel).exists()).toBe(false);
  });

  it('says who a conversation is with', () => {
    const panel = mountPanel({ group: groupOf([{ ...NOOR, last_post_at: 1 }, { ...GROUP, last_post_at: 2 }]) });
    expect(panel.findAll('nldd-text-cell').map((cell) => cell.attributes('supporting-text')))
      .toEqual(['Groepsgesprek', '@noor']);
    expect(panel.findAll('nldd-icon-cell').map((cell) => cell.attributes('icon'))).toEqual(['person-2', 'person']);
  });

  it('names the server only when there is more than one', () => {
    const server = (panel: Panel) => panel.get('nldd-top-title-bar').attributes('supporting-text');
    expect(server(mountPanel())).toBeUndefined();
    expect(server(mountPanel({ namesServer: true }))).toBe('Rijksoverheid');
  });

  it('marks the channel that is open beside it', () => {
    const items = [target('algemeen'), target('random')];
    const panel = mountPanel({ group: groupOf(items), openChannel: items[1] });
    expect(rows(panel).map((row) => row.attributes('current'))).toEqual([undefined, 'true']);
  });

  it('keeps a plain click in the app and leaves a cmd-click to the link', async () => {
    const panel = mountPanel();
    const click = (init: MouseEventInit) => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
      rows(panel)[0].element.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(click({ metaKey: true })).toBe(false);
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/');
    expect(click({})).toBe(true);
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/kanalen/a1/algemeen');
  });

  // Going there would take the page to its top.
  it('stays where it is for the channel that is open', () => {
    const items = [target('algemeen'), target('random')];
    const panel = mountPanel({ group: groupOf(items), openChannel: items[0] });
    const push = vi.spyOn(router, 'push');
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    rows(panel)[0].element.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(push).not.toHaveBeenCalled();
  });

  it('shows 100 rows, then 100 more with focus on the first of those', async () => {
    const panel = mountPanel({ group: groupOf(many(150)) });
    expect(rows(panel)).toHaveLength(100);
    await more(panel).trigger('click');
    await nextTick();
    expect(rows(panel)).toHaveLength(150);
    expect(more(panel).exists()).toBe(false);
    expect(document.activeElement).toBe(rows(panel)[100].element);
  });

  describe('a channel that was opened from elsewhere', () => {
    /** 40px a row, of which the first `inView` fit below the bar. */
    function stubLayout(inView: number) {
      vi.stubGlobal('innerHeight', inView * 40);
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const index = this.tagName === 'NLDD-LIST-ITEM' ? [...this.parentElement!.children].indexOf(this) : -1;
        return { top: index * 40, bottom: (index + 1) * 40 } as DOMRect;
      });
    }
    beforeEach(() => {
      document.documentElement.scrollTop = 0;
    });
    afterEach(() => vi.unstubAllGlobals());

    it('comes into view, with the rows it takes to get there', async () => {
      stubLayout(10);
      const items = many(250);
      const panel = mountPanel({ group: groupOf(items), openChannel: items[210] });
      await twoFrames();
      expect(rows(panel)).toHaveLength(250);
      // Half way down the 400px: 210 rows above it, less those that fit over it.
      expect(document.documentElement.scrollTop).toBe(210 * 40 + 20 - 200);
    });

    it('stays where it is while it is in view', async () => {
      stubLayout(10);
      const items = many(20);
      const panel = mountPanel({ group: groupOf(items), openChannel: items[3] });
      await twoFrames();
      await panel.setProps({ openChannel: items[9] });
      await twoFrames();
      expect(document.documentElement.scrollTop).toBe(0);
      await panel.setProps({ openChannel: items[10] });
      await twoFrames();
      expect(document.documentElement.scrollTop).toBe(10 * 40 + 20 - 200);
    });

    it('moves nothing on a page of its own, or when the list goes first', async () => {
      stubLayout(1);
      const items = many(20);
      mountPanel({ group: groupOf(items), openChannel: items[10], isPage: true });
      mountPanel({ group: groupOf(items), openChannel: items[10] }).unmount();
      await twoFrames();
      expect(document.documentElement.scrollTop).toBe(0);
    });
  });

  it('shows that it is loading', () => {
    const panel = mountPanel({ group: undefined, state: 'loading' });
    expect(panel.get('nldd-top-title-bar').attributes('text')).toBe('Kanalen');
    expect(panel.get('nldd-activity-indicator').attributes('text')).toBe('Kanalen laden...');
    expect(panel.find('nldd-list').exists()).toBe(false);
  });

  it('offers a retry when it could not be loaded', async () => {
    const panel = mountPanel({ group: undefined, state: 'failed' });
    expect(panel.get('nldd-inline-dialog').attributes('text'))
      .toBe('De kanalen en gesprekken konden niet worden geladen.');
    await panel.get('nldd-button[text="Opnieuw proberen"]').trigger('click');
    expect(panel.getComponent(ChannelsPanel).emitted('retry')).toHaveLength(1);
  });

  it('says so when there is no such team', () => {
    const panel = mountPanel({ group: undefined, state: 'not-found' });
    expect(panel.get('nldd-inline-dialog').attributes('text')).toBe('Dit team is niet gevonden.');
  });
});

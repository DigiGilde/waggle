import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import type { Router } from 'vue-router';

vi.mock('../PageShell.vue', () => ({
  default: { name: 'PageShell', props: ['title', 'parent'], template: '<main><slot /></main>' },
}));

import type { AccountTarget, SidebarState } from '../../api/mmCompose';
import { groupChannels, type ChannelGroup } from '../../lib/channelGroups';
import { openSections } from '../../stores/openSections';
import ChannelsPanel from './ChannelsPanel.vue';
import { arranged, category, channelRouter, GROUP, NOOR, target, targetsState, unreadIn } from './testTargets';

let router: Router;

function groupOf(items: AccountTarget[], arrangements?: Record<string, SidebarState>): ChannelGroup {
  return groupChannels(items, targetsState().accounts, arrangements)[0];
}

const many = (count: number) =>
  Array.from({ length: count }, (_, i) => target(`kanaal-${String(i).padStart(3, '0')}`));

/** Keeps the numbers of rows, as routes/Kanalen.vue does. */
function mountPanel(props: Partial<InstanceType<typeof ChannelsPanel>['$props']> = {}) {
  return mount({
    components: { ChannelsPanel },
    inheritAttrs: false,
    setup: () => ({ limits: ref({}) }),
    template: '<ChannelsPanel v-bind="$attrs" v-model:limits="limits" />',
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

  it('marks a muted channel, also for a screen reader', () => {
    const panel = mountPanel({ group: groupOf([target('algemeen'), target('ster', { muted: true })]) });
    const icons = panel.findAll('nldd-list-item').map((row) => row.find('nldd-icon[aria-label="Gedempt"]'));
    expect(icons.map((icon) => icon.exists())).toEqual([false, true]);
    expect(icons[1].attributes('icon')).toBe('speaker-slash');
    expect(icons[1].attributes('aria-hidden')).toBe('false');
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

    it('comes into view once its team is there', async () => {
      stubLayout(10);
      const items = many(20);
      const panel = mountPanel({ group: undefined, state: 'loading', openChannel: items[15] });
      await twoFrames();
      await panel.setProps({ group: groupOf(items), state: 'ready' });
      await twoFrames();
      expect(document.documentElement.scrollTop).toBe(15 * 40 + 20 - 200);
    });

    it('comes into view in its section, with the rows it takes there only', async () => {
      stubLayout(10);
      const items = many(250);
      const panel = mountPanel({
        group: groupOf(items, arranged([
          category('favorites', items.slice(0, 120).map((t) => t.channel_id)),
          category('channels', [], { sorting: 'alpha' }),
        ])),
        openChannel: items[240],
      });
      await twoFrames();
      const [favorites, others] = panel.findAll('nldd-list > nldd-list-item');
      expect(favorites.findAll('[href]')).toHaveLength(100);
      expect(others.findAll('[href]')).toHaveLength(130);
      expect(document.documentElement.scrollTop).toBeGreaterThan(0);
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

  describe('with the sections of Mattermost', () => {
    const PROJECTS = category('custom', ['zeearend', 'havik'], { display_name: 'Projecten' });
    const items = ['algemeen', 'havik', 'ster', 'zeearend'].map((id) => target(id));
    const inSections = (...categories: Parameters<typeof arranged>[0]) => groupOf(items, arranged(categories));

    type Row = ReturnType<Panel['get']>;
    const sectionRows = (panel: Panel) => panel.findAll('nldd-list[type="tree"] > nldd-list-item');
    const title = (row: Row) => row.get(':scope > nldd-title-cell').attributes('text')!;
    const section = (panel: Panel, name: string) => sectionRows(panel).find((row) => title(row) === name)!;
    const channelRows = (row: Row) => row.findAll(':scope > nldd-list-item[slot="children"]');
    const label = (row: Row) => row.get('nldd-text-cell').attributes('text');
    const sections = (panel: Panel) => sectionRows(panel).map((row) => [title(row), channelRows(row).map(label)]);
    const isOpen = (panel: Panel, name: string) => section(panel, name).attributes('expanded') !== undefined;

    beforeEach(() => {
      openSections.value = {};
    });

    it('lists each with its channels, as branches', () => {
      const panel = mountPanel({
        group: inSections(category('favorites', ['ster']), PROJECTS, category('channels', ['algemeen'])),
      });
      expect(panel.get('nldd-list').attributes('accessible-label')).toBe('Digitale Overheid');
      expect(sections(panel)).toEqual([
        ['Favorieten', ['ster']], ['Projecten', ['zeearend', 'havik']], ['Kanalen', ['algemeen']],
      ]);
      for (const row of sectionRows(panel)) {
        expect(row.attributes('button')).toBeDefined();
        expect(row.get('nldd-icon-cell').attributes('disclosure')).toBeDefined();
      }
      expect(panel.findAll('nldd-list-item[href]').map((row) => row.attributes('href')))
        .toEqual(['ster', 'zeearend', 'havik', 'algemeen'].map((id) => `/kanalen/a1/${id}`));
      expect(more(panel).exists()).toBe(false);
    });

    it('keeps a team with one category a plain list', () => {
      const panel = mountPanel({
        group: inSections(category('channels', ['zeearend', 'ster', 'havik', 'algemeen'])),
      });
      expect(panel.get('nldd-list').attributes('type')).toBe('navigation');
      expect(names(panel)).toEqual(['zeearend', 'ster', 'havik', 'algemeen']);
    });

    it('splits the conversations when some are a favourite, and says who they are with', () => {
      const panel = mountPanel({
        group: groupOf([NOOR, { ...GROUP, last_post_at: 9 }], arranged([category('favorites', ['dm-1'])])),
      });
      expect(sections(panel)).toEqual([['Favorieten', ['Noor Bakker']], ['Overige gesprekken', ['Noor, Sam']]]);
      expect(section(panel, 'Favorieten').get('nldd-text-cell').attributes('supporting-text')).toBe('@noor');
    });

    it('opens a section unless Mattermost has it folded, and the choice made here wins', async () => {
      const group = inSections(category('favorites', ['ster']), { ...PROJECTS, collapsed: true }, category('channels', []));
      const panel = mountPanel({ group });
      const states = (p: Panel) => ['Favorieten', 'Projecten', 'Kanalen'].map((name) => isOpen(p, name));
      expect(states(panel)).toEqual([true, false, true]);
      // Folded rows stay there, or the tree could not open them from the keyboard.
      expect(sections(panel)[1]).toEqual(['Projecten', ['zeearend', 'havik']]);

      await section(panel, 'Favorieten').trigger('click');
      await section(panel, 'Projecten').get('nldd-title-cell').trigger('click');
      expect(states(panel)).toEqual([false, true, true]);
      expect(openSections.value).toEqual({ 'a1:t1:favorites': false, 'a1:t1:cat-custom': true });

      panel.unmount();
      expect(states(mountPanel({ group }))).toEqual([false, true, true]);
    });

    it('a click on a channel goes there and leaves its section open', async () => {
      const panel = mountPanel({ group: inSections(category('favorites', ['ster']), category('channels', [])) });
      const reached = vi.fn();
      section(panel, 'Favorieten').element.addEventListener('click', reached);
      await panel.get('[href="/kanalen/a1/ster"] nldd-text-cell').trigger('click');
      await flushPromises();
      expect(router.currentRoute.value.path).toBe('/kanalen/a1/ster');
      expect(reached).not.toHaveBeenCalled();
      expect(isOpen(panel, 'Favorieten')).toBe(true);
    });

    it('shows 100 rows per section, and "Toon meer" adds to that section only', async () => {
      const [favorites, others] = ['ster', 'kanaal'].map((prefix) =>
        Array.from({ length: 150 }, (_, i) => target(`${prefix}-${String(i).padStart(3, '0')}`)));
      const panel = mountPanel({
        group: groupOf([...favorites, ...others], arranged([
          category('favorites', favorites.map((t) => t.channel_id)),
          category('channels', [], { sorting: 'alpha' }),
        ])),
      });
      const counts = () => sections(panel).map(([, channels]) => channels.length);
      expect(counts()).toEqual([101, 101]);

      const last = channelRows(section(panel, 'Kanalen')).at(-1)!;
      expect(label(last)).toBe('Toon meer');
      await last.trigger('click');
      await nextTick();
      expect(counts()).toEqual([101, 150]);
      expect(document.activeElement?.getAttribute('href')).toBe('/kanalen/a1/kanaal-100');
      expect(isOpen(panel, 'Kanalen')).toBe(true);
    });

    it('counts what is unread on a folded section, and per channel on an open one', async () => {
      const panel = mountPanel({
        group: inSections(PROJECTS, category('channels', [])),
        unread: unreadIn(
          { channel_id: 'havik', unread_count: 2 },
          { channel_id: 'zeearend', unread_count: 3 },
        ),
      });
      const onSection = () => section(panel, 'Projecten').findAll(':scope > nldd-cell nldd-badge').length;
      const inSection = () => section(panel, 'Projecten').findAll('[slot="children"] nldd-badge').length;
      expect([onSection(), inSection()]).toEqual([0, 2]);
      await section(panel, 'Projecten').trigger('click');
      expect(onSection()).toBe(1);
    });

    it('marks the open channel, and the section it is folded into', async () => {
      const group = inSections(category('favorites', ['ster']), category('channels', []));
      const panel = mountPanel({ group, openChannel: items[2] });
      const marked = () => panel.findAll('nldd-list-item[current]').map((row) => row.attributes('href') ?? title(row));
      expect(marked()).toEqual(['/kanalen/a1/ster']);
      expect(panel.get('[href="/kanalen/a1/ster"]').attributes('aria-current')).toBe('page');
      await section(panel, 'Favorieten').trigger('click');
      expect(marked()).toEqual(['Favorieten', '/kanalen/a1/ster']);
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

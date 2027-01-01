import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

import { ApiError } from '../api/client';
import type { AccountTarget, AllTargetsState } from '../api/mmCompose';

const { useAllTargets, push, historyState } = vi.hoisted(() => ({
  useAllTargets: vi.fn(),
  push: vi.fn(),
  historyState: { position: 1, forward: null as string | null },
}));

vi.mock('../components/PageShell.vue', () => ({
  default: { name: 'PageShell', template: '<div><slot /></div>' },
}));
vi.mock('../components/topnav/TopNav.vue', () => ({
  default: { name: 'TopNav', template: '<div />' },
}));
vi.mock('../api/mmCompose', () => ({ useAllTargets }));
vi.mock('vue-router', async () => {
  const actual = await vi.importActual<typeof import('vue-router')>('vue-router');
  return {
    ...actual,
    useRouter: () => ({
      push,
      options: { history: { state: historyState } },
      resolve: ({ params }: { params: { accountId: string; channelId: string } }) => ({
        href: `/kanalen/${params.accountId}/${params.channelId}`,
      }),
    }),
  };
});

import { resetSearchOverlay, useSearchOverlay } from '../stores/searchOverlay';
import { resetSectionCollapseState } from '../stores/sectionCollapseState';
import Kanalen from './Kanalen.vue';

function target(channelId: string, overrides: Partial<AccountTarget> = {}): AccountTarget {
  return {
    kind: 'channel',
    channel_id: channelId,
    channel_type: 'O',
    display_name: channelId,
    team_id: 't1',
    team_display_name: 'Digitale Overheid',
    avatar_version: 0,
    last_post_at: 0,
    last_viewed_at: 0,
    accountId: 'a1',
    accountLabel: 'Rijksoverheid',
    ...overrides,
  };
}

const NOOR = target('dm-1', {
  kind: 'conversation',
  channel_type: 'D',
  display_name: 'Noor Bakker',
  username: 'noor',
  team_id: null,
  team_display_name: null,
});
const GROUP = target('gm-1', {
  kind: 'conversation',
  channel_type: 'G',
  display_name: 'Noor, Sam',
  team_id: null,
  team_display_name: null,
});

const OPS = { team_id: 't2', team_display_name: 'Beheer en Operatie' };
const COLLAPSE_KEY = 'waggle:section-collapse-v1';
const TAB_KEY = 'waggle:postvak-server-tab-v1';

const ONE_ACCOUNT = [{ id: 'a1', label: 'Rijksoverheid' }];
const TWO_ACCOUNTS = [...ONE_ACCOUNT, { id: 'a2', label: 'Gemeente' }];

function mountPage(state: Partial<AllTargetsState> = {}) {
  useAllTargets.mockReturnValue(ref({
    items: [],
    accounts: ONE_ACCOUNT,
    hasNoAccount: false,
    isLoading: false,
    isPartial: false,
    pendingAccountIds: [],
    isAllFailed: false,
    accountErrors: [],
    refetch: vi.fn(),
    ...state,
  }));
  return mount(Kanalen, { attachTo: document.body });
}

type Page = ReturnType<typeof mountPage>;

// Dispatched on the field itself: it carries the listener.
async function emitOnField(page: Page, type: 'input' | 'search', value: string) {
  page.get('nldd-search-field').element.dispatchEvent(new CustomEvent(type, { detail: { value } }));
  await nextTick();
}

function names(page: Page) {
  return page.findAll('nldd-text-cell').map((c) => c.attributes('text'));
}

function supporting(page: Page) {
  return page.findAll('nldd-text-cell').map((c) => c.attributes('supporting-text'));
}

function hrefs(page: Page) {
  return page.findAll('nldd-list-item[href]').map((i) => i.attributes('href'));
}

function groupRow(page: Page, label: string) {
  return page.findAll('nldd-list[type="tree"] > nldd-list-item')
    .find((row) => row.get('nldd-text-cell').attributes('text') === label)!;
}

function isOpen(page: Page, label: string) {
  // NLDD reads `expanded="false"` as open, so only its absence means folded.
  return groupRow(page, label).attributes('expanded') !== undefined;
}

/** Every group with the names of its child rows. */
function tree(page: Page) {
  return page.findAll('nldd-list[type="tree"] > nldd-list-item').map((row) => {
    const [label, ...children] = row.findAll('nldd-text-cell').map((c) => c.attributes('text'));
    return [label, children];
  });
}

async function open(page: Page, label: string) {
  await groupRow(page, label).trigger('click');
}

async function chooseTab(page: Page, accountId: string) {
  const item = page.get(`nldd-tab-bar-item[data-account-id="${accountId}"]`).element;
  // Dispatched on the bar itself: it carries the listener.
  page.get('nldd-tab-bar').element.dispatchEvent(new CustomEvent('tab-change', { detail: { item } }));
  await nextTick();
}

function tabs(page: Page) {
  return page.findAll('nldd-tab-bar-item').map((t) => [t.attributes('text'), t.attributes('current')]);
}

function arrowDown(page: Page, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true, ...init });
  page.get('nldd-search-field').element.dispatchEvent(event);
  return event;
}

/** The channel ids of the rows that got focus, in order. */
function trackFocus() {
  const focused: (string | undefined)[] = [];
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
    focused.push(this.getAttribute('href')?.split('/').at(-1));
  });
  return focused;
}

function stubPointer(fine: boolean) {
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: fine } as MediaQueryList);
}

describe('Kanalen', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    push.mockReset();
    Object.assign(historyState, { position: 1, forward: null });
    document.body.innerHTML = '';
    localStorage.clear();
    resetSectionCollapseState();
    resetSearchOverlay();
  });

  // "Toon meer" owes its focus a frame. Left pending, it lands in the next test.
  afterEach(() => new Promise(requestAnimationFrame));

  it('groups the channels per team, with the direct messages last', () => {
    const page = mountPage({
      items: [
        { ...NOOR, last_post_at: 5 },
        target('random'),
        target('algemeen'),
        { ...GROUP, last_post_at: 9 },
        target('ops', OPS),
      ],
    });

    expect(page.get('h1').text()).toBe('Kanalen');
    expect(page.get('nldd-list').attributes('accessible-label')).toBe('Kanalen en gesprekken');
    expect(tree(page)).toEqual([
      ['Beheer en Operatie', ['ops']],
      ['Digitale Overheid', ['algemeen', 'random']],
      ['Directe berichten', ['Noor, Sam', 'Noor Bakker']],
    ]);
    expect(supporting(page).filter(Boolean)).toEqual(['Groepsgesprek', '@noor']);
    expect(hrefs(page)).toEqual([
      '/kanalen/a1/ops', '/kanalen/a1/algemeen', '/kanalen/a1/random',
      '/kanalen/a1/gm-1', '/kanalen/a1/dm-1',
    ]);
    expect(
      page.findAll('nldd-list-item[href]').map((i) => i.get('nldd-icon-cell').attributes('icon')),
    ).toEqual([
      'message-rectangle-text', 'message-rectangle-text', 'message-rectangle-text',
      'person-2', 'person',
    ]);
    expect(page.findAll('nldd-list-item[href]').every((i) => i.attributes('slot') === 'children')).toBe(true);
  });

  it('names the server on the group, and only when there is more than one', () => {
    const items = [
      target('gedeeld'),
      target('gedeeld', { accountId: 'a2', accountLabel: 'Gemeente' }),
    ];
    const page = mountPage({ items, accounts: TWO_ACCOUNTS });
    expect(supporting(page)).toEqual(['Rijksoverheid', undefined, 'Gemeente', undefined]);
    expect(hrefs(page)).toEqual(['/kanalen/a1/gedeeld', '/kanalen/a2/gedeeld']);

    expect(supporting(mountPage({ items: [target('gedeeld')] }))).toEqual([undefined, undefined]);
  });

  it('starts with every group folded, opens one and remembers that', async () => {
    const items = [target('algemeen'), target('ops', OPS), NOOR];
    const page = mountPage({ items });
    expect(['Beheer en Operatie', 'Digitale Overheid', 'Directe berichten'].map((g) => isOpen(page, g)))
      .toEqual([false, false, false]);
    // The rows are there all the same: the tree opens a group from the keyboard only when it has them.
    expect(tree(page)[1]).toEqual(['Digitale Overheid', ['algemeen']]);

    await open(page, 'Digitale Overheid');
    expect(isOpen(page, 'Digitale Overheid')).toBe(true);
    expect(isOpen(page, 'Beheer en Operatie')).toBe(false);
    expect(JSON.parse(localStorage.getItem(COLLAPSE_KEY)!)).toEqual({ 'kanalen:a1:t1': true });

    page.unmount();
    resetSectionCollapseState();
    const again = mountPage({ items });
    expect(isOpen(again, 'Digitale Overheid')).toBe(true);
    await groupRow(again, 'Digitale Overheid').trigger('click');
    expect(isOpen(again, 'Digitale Overheid')).toBe(false);
  });

  it('opens on a click that lands on a cell of the group row', async () => {
    const page = mountPage({ items: [target('algemeen')] });
    await groupRow(page, 'Digitale Overheid').get('nldd-text-cell').trigger('click');
    expect(isOpen(page, 'Digitale Overheid')).toBe(true);
  });

  it('shows the logo of a team, with its initials for when it has none', () => {
    const page = mountPage({
      items: [target('algemeen'), target('los', { team_id: '', team_display_name: null }), NOOR],
    });
    const avatar = (label: string) => groupRow(page, label).get('nldd-avatar');

    expect(avatar('Digitale Overheid').attributes()).toMatchObject({
      src: '/api/mm/team-image/t1?account_id=a1', initials: 'DO',
    });
    expect(avatar('Overige kanalen').attributes()).toMatchObject({ icon: 'message-rectangle-text' });
    expect(avatar('Directe berichten').attributes()).toMatchObject({ icon: 'person-2' });
    for (const label of ['Overige kanalen', 'Directe berichten']) {
      expect(avatar(label).attributes('src')).toBeUndefined();
      expect(avatar(label).attributes('initials')).toBeUndefined();
    }
    // The name stands beside every one of them.
    expect(page.findAll('nldd-avatar').every((a) => a.attributes('decorative') !== undefined)).toBe(true);
  });

  it('escapes the ids in the address of a logo', () => {
    const page = mountPage({
      items: [target('algemeen', { team_id: 't/1', accountId: 'a&1' })],
      accounts: [{ id: 'a&1', label: 'Rijksoverheid' }],
    });
    expect(page.get('nldd-avatar').attributes('src')).toBe('/api/mm/team-image/t%2F1?account_id=a%261');
  });

  it('opening a channel leaves its group open', async () => {
    const page = mountPage({ items: [target('algemeen')] });
    await open(page, 'Digitale Overheid');
    const row = page.get('nldd-list-item[href]');
    // NLDD focuses the group row, and scrolls to it, on every click that reaches it.
    const reached = vi.fn();
    groupRow(page, 'Digitale Overheid').element.addEventListener('click', reached);

    await row.trigger('click');
    await row.get('nldd-text-cell').trigger('click');
    expect(reached).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledTimes(2);
    expect(isOpen(page, 'Digitale Overheid')).toBe(true);
  });

  it('shows 100 rows per group and adds 100 to that group only', async () => {
    const many = (prefix: string, overrides = {}) =>
      Array.from({ length: 150 }, (_, i) => target(`${prefix}-${i}`, overrides));
    const page = mountPage({ items: [...many('ops', OPS), ...many('kanaal')] });
    const rows = () => tree(page).map(([, children]) => children!.length);
    const more = () => groupRow(page, 'Digitale Overheid').findAll('nldd-list-item[button]');

    // The 101st row is "Toon meer".
    expect(rows()).toEqual([101, 101]);
    expect(names(page).at(-1)).toBe('Toon meer');
    await more()[0].trigger('click');
    expect(rows()).toEqual([101, 150]);
    expect(more()).toHaveLength(0);
  });

  it('moves focus to the first new row of the group after "Toon meer"', async () => {
    const items = Array.from({ length: 150 }, (_, i) => target(`kanaal-${String(i).padStart(3, '0')}`));
    const page = mountPage({ items: [target('ops', OPS), ...items] });
    await open(page, 'Digitale Overheid');
    const focused = trackFocus();

    await groupRow(page, 'Digitale Overheid').get('nldd-list-item[button]').trigger('click');
    await nextTick();
    expect(tree(page)[1][1]).toHaveLength(150);
    // Not in the click itself: NLDD focuses the clicked row once our listener is done.
    expect(focused).toEqual([]);
    await vi.waitFor(() => expect(focused).toEqual(['kanaal-100']));
    expect(isOpen(page, 'Digitale Overheid')).toBe(true);
  });

  it('searches in one flat list, on every word, and ranks people first', async () => {
    const page = mountPage({ items: [target('noordzee'), target('algemeen'), NOOR, GROUP] });
    await emitOnField(page, 'input', ' NOOR ');
    expect(page.find('nldd-list[type="tree"]').exists()).toBe(false);
    expect(names(page)).toEqual(['Noor Bakker', 'Noor, Sam', 'noordzee']);
    expect(supporting(page)).toEqual(['@noor', 'Groepsgesprek', 'Digitale Overheid']);
    await emitOnField(page, 'input', 'noor bak');
    expect(names(page)).toEqual(['Noor Bakker']);
    await emitOnField(page, 'input', '');
    expect(tree(page).map(([label]) => label)).toEqual(['Digitale Overheid', 'Directe berichten']);
  });

  it('finds a channel in a folded group', async () => {
    const page = mountPage({ items: [target('algemeen')] });
    expect(isOpen(page, 'Digitale Overheid')).toBe(false);
    await emitOnField(page, 'input', 'alg');
    expect(names(page)).toEqual(['algemeen']);
  });

  it('reads "@noor" as "noor": the row shows the username with an "@" it does not carry', async () => {
    const page = mountPage({ items: [target('algemeen'), target('noordzee'), NOOR] });
    await emitOnField(page, 'input', '@noor');
    expect(names(page)).toEqual(['Noor Bakker', 'noordzee']);
    await emitOnField(page, 'input', '@noor @bak');
    expect(names(page)).toEqual(['Noor Bakker']);
  });

  describe('for a screen reader', () => {
    const status = (page: Page) => page.get('[role="status"]');

    it('says how many rows a query leaves, and says nothing without one', async () => {
      const page = mountPage({ items: [target('noordzee'), target('algemeen'), NOOR] });
      expect(status(page).text()).toBe('');

      await emitOnField(page, 'input', 'noor');
      expect(status(page).text()).toBe('2 kanalen en gesprekken');
      await emitOnField(page, 'input', 'alg');
      expect(status(page).text()).toBe('1 kanaal of gesprek');
      await emitOnField(page, 'input', '');
      expect(status(page).text()).toBe('');
    });

    it('says that a query found nothing', async () => {
      const page = mountPage({ items: [target('algemeen')] });
      await emitOnField(page, 'input', 'zzz');
      expect(status(page).text()).toBe('Geen kanaal of gesprek gevonden voor "zzz".');
    });

    it('waits for a server that has not answered yet', async () => {
      const page = mountPage({
        items: [target('algemeen')],
        accounts: TWO_ACCOUNTS,
        isPartial: true,
        pendingAccountIds: ['a2'],
      });
      await emitOnField(page, 'input', 'alg');
      expect(names(page)).toEqual(['algemeen']);
      expect(status(page).text()).toBe('');
    });

    it('is there before the first list is, so its first text is spoken', () => {
      expect(status(mountPage({ isLoading: true })).text()).toBe('');
      expect(status(mountPage({ hasNoAccount: true, accounts: [] })).text()).toBe('');
    });
  });

  describe('with more than one server', () => {
    const onA2 = { accountId: 'a2', accountLabel: 'Gemeente' };
    const items = [
      target('algemeen'),
      NOOR,
      target('gedeeld'),
      target('gedeeld', onA2),
      target('raad', { ...onA2, ...OPS }),
    ];
    const two = (state: Partial<AllTargetsState> = {}) =>
      mountPage({ items, accounts: TWO_ACCOUNTS, ...state });

    it('has no tabs with one server', () => {
      const page = mountPage({ items: [target('algemeen')] });
      expect(page.find('nldd-tab-bar').exists()).toBe(false);
      expect(page.find('[role="tabpanel"]').exists()).toBe(false);
    });

    it('offers a tab per server, with every server first', () => {
      const page = two();
      expect(page.get('nldd-tab-bar').attributes('accessible-label')).toBe('Servers');
      expect(tabs(page)).toEqual([
        ['Alle servers', 'true'], ['Rijksoverheid', undefined], ['Gemeente', undefined],
      ]);
      expect(tree(page).map(([label]) => label)).toEqual([
        'Digitale Overheid', 'Directe berichten', 'Beheer en Operatie', 'Digitale Overheid',
      ]);
    });

    it('shows one server under its tab and no longer names it', async () => {
      const page = two();
      await chooseTab(page, 'a2');

      expect(tabs(page)).toEqual([
        ['Alle servers', undefined], ['Rijksoverheid', undefined], ['Gemeente', 'true'],
      ]);
      expect(tree(page)).toEqual([
        ['Beheer en Operatie', ['raad']], ['Digitale Overheid', ['gedeeld']],
      ]);
      expect(supporting(page).filter(Boolean)).toEqual([]);
      expect(localStorage.getItem(TAB_KEY)).toBe('a2');

      await chooseTab(page, '');
      expect(tree(page)).toHaveLength(4);
      expect(localStorage.getItem(TAB_KEY)).toBeNull();
    });

    it('searches within the chosen server only', async () => {
      const page = two();
      await chooseTab(page, 'a2');
      await emitOnField(page, 'input', 'gedeeld');
      expect(hrefs(page)).toEqual(['/kanalen/a2/gedeeld']);
      expect(supporting(page)).toEqual(['Digitale Overheid']);

      await emitOnField(page, 'search', 'gedeeld');
      expect(push).toHaveBeenCalledExactlyOnceWith({
        name: 'channel', params: { accountId: 'a2', channelId: 'gedeeld' },
      });

      await emitOnField(page, 'input', 'noor');
      const dialog = page.get('nldd-inline-dialog[slot="empty"]');
      expect(dialog.attributes('text')).toBe('Geen kanaal of gesprek gevonden voor "noor" op Gemeente.');
      expect(dialog.attributes('supporting-text')).toBe('Probeer een ander woord, of kijk onder "Alle servers".');
    });

    it('starts the matches over when another server is chosen', async () => {
      const many = Array.from({ length: 150 }, (_, i) => target(`kanaal-${i}`));
      const page = two({ items: [...many, target('kanaal-x', onA2)] });
      await emitOnField(page, 'input', 'kanaal');
      await page.get('nldd-button[text="Toon meer"]').trigger('click');
      expect(names(page)).toHaveLength(151);

      await chooseTab(page, 'a1');
      expect(names(page)).toHaveLength(100);
    });

    it('opens on the server chosen last time, here or in the Postvak', () => {
      localStorage.setItem(TAB_KEY, 'a2');
      const page = two();
      expect(tabs(page).map(([, current]) => current)).toEqual([undefined, undefined, 'true']);
      expect(tree(page).map(([label]) => label)).toEqual(['Beheer en Operatie', 'Digitale Overheid']);
    });

    it('falls back to every server when the remembered one is gone, without forgetting it', () => {
      localStorage.setItem(TAB_KEY, 'weg');
      const page = two();
      expect(tabs(page)[0]).toEqual(['Alle servers', 'true']);
      expect(tree(page)).toHaveLength(4);
      expect(localStorage.getItem(TAB_KEY)).toBe('weg');
    });

    it('says a server without channels has none', async () => {
      const page = two({ items: [target('algemeen')] });
      await chooseTab(page, 'a2');
      expect(page.get('nldd-inline-dialog[slot="empty"]').attributes('text'))
        .toBe('Geen kanalen of gesprekken gevonden op Gemeente.');
    });

    describe('when a server did not load', () => {
      const down = (accountId: string, label: string) =>
        ({ accountId, label, error: new ApiError(502, null, 'x') });
      const NOT_LOADED = 'De kanalen en gesprekken op Gemeente konden niet worden geladen.';
      const dialog = (page: Page) => page.get('nldd-inline-dialog[slot="empty"]');

      it('says so under its tab instead of calling it empty, and offers a retry', async () => {
        const refetch = vi.fn();
        localStorage.setItem(TAB_KEY, 'a2');
        const page = two({ items: [target('algemeen')], accountErrors: [down('a2', 'Gemeente')], refetch });

        expect(page.get('nldd-banner').attributes('text')).toBe('Kon geen verbinding maken met Gemeente.');
        expect(dialog(page).attributes('text')).toBe(NOT_LOADED);
        await emitOnField(page, 'input', 'x');
        expect(dialog(page).attributes('text')).toBe(NOT_LOADED);
        expect(dialog(page).attributes('supporting-text')).toBeUndefined();

        await dialog(page).get('nldd-button[slot="actions"]').trigger('click');
        expect(refetch).toHaveBeenCalledOnce();
      });

      it('still says the others are shown under the tab of one that did load', async () => {
        const page = two({ items: [target('algemeen')], accountErrors: [down('a2', 'Gemeente')] });
        await chooseTab(page, 'a1');
        expect(page.get('nldd-banner').attributes('text'))
          .toBe('Kon geen verbinding maken met Gemeente. De andere account(s) worden wel getoond.');
        expect(tree(page)).toEqual([['Digitale Overheid', ['algemeen']]]);
      });

      it('keeps the earlier channels of a server whose refetch failed', async () => {
        const page = two({ accountErrors: [down('a2', 'Gemeente')] });
        await chooseTab(page, 'a2');
        expect(tree(page).map(([label]) => label)).toEqual(['Beheer en Operatie', 'Digitale Overheid']);
      });

      it('leaves the retry to the banner when every server failed', () => {
        localStorage.setItem(TAB_KEY, 'a2');
        const page = two({
          items: [target('algemeen')],
          isAllFailed: true,
          accountErrors: [down('a1', 'Rijksoverheid'), down('a2', 'Gemeente')],
        });
        expect(dialog(page).attributes('text')).toBe(NOT_LOADED);
        expect(dialog(page).find('nldd-button').exists()).toBe(false);
        expect(page.get('nldd-banner nldd-button').attributes('text')).toBe('Opnieuw proberen');
      });
    });

    it('waits for the chosen server only', async () => {
      const page = two({ items: [target('algemeen')], isPartial: true, pendingAccountIds: ['a2'] });
      const loading = () => page.find('nldd-activity-indicator').exists();

      await chooseTab(page, 'a1');
      expect(tree(page)).toEqual([['Digitale Overheid', ['algemeen']]]);
      expect(loading()).toBe(false);
      await emitOnField(page, 'input', 'zzz');
      expect(page.get('nldd-inline-dialog[slot="empty"]').attributes('text'))
        .toBe('Geen kanaal of gesprek gevonden voor "zzz" op Rijksoverheid.');
      expect(loading()).toBe(false);

      await chooseTab(page, 'a2');
      expect(page.find('nldd-inline-dialog').exists()).toBe(false);
      expect(page.get('nldd-activity-indicator').attributes('text')).toBe('Kanalen laden...');
    });

    it('names the panel after the chosen tab', async () => {
      const page = two();
      const tabId = (accountId: string) =>
        page.get(`nldd-tab-bar-item[data-account-id="${accountId}"]`).attributes('id');
      const panel = page.get('[role="tabpanel"]');

      expect(panel.attributes('aria-labelledby')).toBe(tabId(''));
      expect(page.findAll('nldd-tab-bar-item').every((t) => t.attributes('controls') === panel.attributes('id')))
        .toBe(true);
      await chooseTab(page, 'a2');
      expect(panel.attributes('aria-labelledby')).toBe(tabId('a2'));
      expect(panel.find('nldd-search-field').exists()).toBe(true);
      expect(panel.find('nldd-list').exists()).toBe(true);
    });
  });

  it('takes "/" as "to the search field", and opens no list filter', async () => {
    stubPointer(false);
    const page = mountPage({ items: [target('algemeen')] });
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    const overlay = useSearchOverlay();

    overlay.open();
    await flushPromises();

    expect(overlay.isOpen.value).toBe(false);
    expect(focus.mock.instances).toEqual([page.get('nldd-search-field').element]);
  });

  it('closes a list filter left open on the page before', async () => {
    useSearchOverlay().open();
    mountPage();
    await flushPromises();
    expect(useSearchOverlay().isOpen.value).toBe(false);
  });

  describe('arrow down in the search field', () => {
    it('goes to the first group', () => {
      const page = mountPage({ items: [target('algemeen'), target('ops', OPS)] });
      const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(() => {});

      const event = arrowDown(page);
      expect(focus.mock.contexts).toEqual([groupRow(page, 'Beheer en Operatie').element]);
      expect(event.defaultPrevented).toBe(true);
    });

    it('goes to the first match', async () => {
      const page = mountPage({ items: [target('algemeen'), target('alfa')] });
      await emitOnField(page, 'input', 'al');
      const focused = trackFocus();

      arrowDown(page);
      expect(focused).toEqual([hrefs(page)[0].split('/').at(-1)]);
    });

    it.each([
      ['with Shift', { shiftKey: true }],
      ['with Alt', { altKey: true }],
      ['with Ctrl', { ctrlKey: true }],
      ['with Cmd', { metaKey: true }],
      ['while composing', { isComposing: true }],
    ])('is left alone %s', (_, init) => {
      const page = mountPage({ items: [target('algemeen')] });
      const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(() => {});

      expect(arrowDown(page, init).defaultPrevented).toBe(false);
      expect(focus).not.toHaveBeenCalled();
    });

    it('is left alone without a row to go to', async () => {
      const page = mountPage({ items: [target('algemeen')] });
      await emitOnField(page, 'input', 'zzz');
      const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(() => {});

      expect(arrowDown(page).defaultPrevented).toBe(false);
      expect(focus).not.toHaveBeenCalled();
    });

    it('leaves the other keys alone', () => {
      const page = mountPage({ items: [target('algemeen')] });
      const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(() => {});
      const event = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
      page.get('nldd-search-field').element.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(focus).not.toHaveBeenCalled();
    });
  });

  it('calls a direct conversation without a username just that among the matches', async () => {
    const page = mountPage({ items: [{ ...NOOR, username: null }] });
    expect(supporting(page)).toEqual([undefined, undefined]);
    await emitOnField(page, 'input', 'noor');
    expect(supporting(page)).toEqual(['Direct bericht']);
  });

  it('names the server on every match when there is more than one', async () => {
    const page = mountPage({
      items: [target('gedeeld'), target('gedeeld', { accountId: 'a2', accountLabel: 'Gemeente' })],
      accounts: TWO_ACCOUNTS,
    });
    await emitOnField(page, 'input', 'gedeeld');
    expect(supporting(page)).toEqual([
      'Digitale Overheid, Rijksoverheid', 'Digitale Overheid, Gemeente',
    ]);
  });

  it('Enter opens the first row shown', async () => {
    const page = mountPage({ items: [target('algemeen'), NOOR] });
    await emitOnField(page, 'input', 'noor');
    await emitOnField(page, 'search', 'noor');
    expect(push).toHaveBeenCalledExactlyOnceWith({
      name: 'channel', params: { accountId: 'a1', channelId: 'dm-1' },
    });
  });

  it.each(['', '  '])('Enter does nothing with an empty field (%j)', async (value) => {
    const page = mountPage({ items: [target('algemeen')] });
    await emitOnField(page, 'input', value);
    await emitOnField(page, 'search', value);
    expect(push).not.toHaveBeenCalled();
  });

  it('Enter does nothing without a match', async () => {
    const page = mountPage({ items: [target('algemeen')] });
    await emitOnField(page, 'input', 'zzz');
    await emitOnField(page, 'search', 'zzz');
    expect(push).not.toHaveBeenCalled();
  });

  it('keeps a plain click in the SPA and leaves a cmd-click to the link', () => {
    const page = mountPage({ items: [target('algemeen')] });
    const row = page.get('nldd-list-item[href]').element;

    const modified = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    row.dispatchEvent(modified);
    expect(modified.defaultPrevented).toBe(false);
    expect(push).not.toHaveBeenCalled();

    const plain = new MouseEvent('click', { bubbles: true, cancelable: true });
    row.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(true);
    expect(push).toHaveBeenCalledWith({
      name: 'channel', params: { accountId: 'a1', channelId: 'algemeen' },
    });
  });

  it('shows 100 matches at a time and starts over on a new query', async () => {
    const items = Array.from({ length: 250 }, (_, i) => target(`kanaal-${i}`));
    const page = mountPage({ items });
    const more = () => page.find('nldd-button[text="Toon meer"]');
    expect(more().exists()).toBe(false);

    await emitOnField(page, 'input', 'kanaal');
    expect(names(page)).toHaveLength(100);
    await more().trigger('click');
    expect(names(page)).toHaveLength(200);

    await emitOnField(page, 'input', 'kanaal-');
    expect(names(page)).toHaveLength(100);

    await more().trigger('click');
    await more().trigger('click');
    expect(names(page)).toHaveLength(250);
    expect(more().exists()).toBe(false);
  });

  it('moves focus to the first new match after "Toon meer"', async () => {
    const items = Array.from({ length: 150 }, (_, i) => target(`kanaal-${String(i).padStart(3, '0')}`));
    const page = mountPage({ items });
    await emitOnField(page, 'input', 'kanaal');
    const focused = trackFocus();

    await page.get('nldd-button[text="Toon meer"]').trigger('click');
    await nextTick();
    expect(hrefs(page)).toHaveLength(150);
    await vi.waitFor(() => expect(focused).toEqual([hrefs(page)[100].split('/').at(-1)]));
  });

  describe('left with a filter', () => {
    /** Goes to another history entry, which is where vue-router is once the page goes. */
    function leaveFor(page: Page, position: number) {
      Object.assign(historyState, { position, forward: null });
      page.unmount();
    }

    async function filtered() {
      const page = mountPage({ items: Array.from({ length: 250 }, (_, i) => target(`kanaal-${i}`)) });
      await emitOnField(page, 'input', 'kanaal');
      await page.get('nldd-button[text="Toon meer"]').trigger('click');
      return page;
    }

    function openList(position: number, forward: string | null) {
      Object.assign(historyState, { position, forward });
      return mountPage({ items: Array.from({ length: 250 }, (_, i) => target(`kanaal-${i}`)) });
    }

    function filterOf(page: Page) {
      return page.get('nldd-search-field').attributes('value');
    }

    it('comes back with the filter and the rows it had', async () => {
      leaveFor(await filtered(), 2);

      const page = openList(1, '/kanalen/a1/kanaal-1');
      expect(filterOf(page)).toBe('kanaal');
      expect(hrefs(page)).toHaveLength(200);
    });

    it('comes back as it was after another list was opened in between', async () => {
      leaveFor(await filtered(), 2);
      leaveFor(openList(3, null), 2);

      expect(filterOf(openList(1, '/kanalen/a1/kanaal-1'))).toBe('kanaal');
    });

    it('starts empty when it is opened anew', async () => {
      leaveFor(await filtered(), 2);
      expect(filterOf(openList(3, null))).toBe('');
    });

    it('starts empty in the place of a list the reader went back past', async () => {
      leaveFor(await filtered(), 2);
      expect(filterOf(openList(1, null))).toBe('');
    });
  });

  it('keeps loading under the list while another server has not answered', async () => {
    const page = mountPage({
      items: [target('algemeen')],
      accounts: TWO_ACCOUNTS,
      isPartial: true,
      pendingAccountIds: ['a2'],
    });
    const indicator = () => page.get('nldd-activity-indicator').attributes('text');
    expect(tree(page)).toEqual([['Digitale Overheid', ['algemeen']]]);
    expect(indicator()).toBe('Kanalen laden...');

    await emitOnField(page, 'input', 'zzz');
    expect(names(page)).toEqual([]);
    expect(page.find('nldd-inline-dialog').exists()).toBe(false);
    expect(indicator()).toBe('Kanalen laden...');
  });

  it('shows that it is loading instead of an empty list', () => {
    const page = mountPage({ isLoading: true });
    expect(page.get('nldd-activity-indicator').attributes('text')).toBe('Kanalen laden...');
    expect(page.find('nldd-list').exists()).toBe(false);
    expect(page.find('nldd-search-field').exists()).toBe(true);
  });

  it('tells an empty account apart from a query without matches', async () => {
    const empty = mountPage();
    const dialog = () => empty.get('nldd-inline-dialog[slot="empty"]');
    expect(dialog().attributes('text')).toBe('Geen kanalen of gesprekken gevonden.');

    await emitOnField(empty, 'input', 'zzz');
    expect(dialog().attributes('text')).toBe('Geen kanaal of gesprek gevonden voor "zzz".');
    expect(dialog().attributes('supporting-text')).toBe('Probeer een ander woord.');
  });

  it('leaves a missing account to the status banner', () => {
    const page = mountPage({ hasNoAccount: true, accounts: [] });
    expect(page.find('nldd-search-field').exists()).toBe(false);
    expect(page.find('nldd-list').exists()).toBe(false);
  });

  it.each([
    [new ApiError(502, null, 'x'), 'Mattermost is niet bereikbaar.'],
    [new ApiError(429, null, 'x'), 'Mattermost limiteert onze aanvragen. Probeer het over een paar minuten opnieuw.'],
    [new ApiError(401, null, 'x'), 'Kanalen en gesprekken kunnen niet worden geladen tot de Mattermost-koppeling is hersteld.'],
    // Once the sync has marked the token expired the server answers 404.
    [new ApiError(404, null, 'mattermost not linked'), 'Kanalen en gesprekken kunnen niet worden geladen tot de Mattermost-koppeling is hersteld.'],
  ])('says why nothing loaded (%#) and offers a retry', async (error, text) => {
    const refetch = vi.fn();
    const page = mountPage({
      isAllFailed: true,
      accountErrors: [{ accountId: 'a1', label: 'Rijksoverheid', error }],
      refetch,
    });
    expect(page.get('nldd-banner').attributes('text')).toBe(text);
    expect(page.find('nldd-list').exists()).toBe(false);
    await page.get('nldd-button').trigger('click');
    expect(refetch).toHaveBeenCalledOnce();
  });

  it('blames the link only when every server refuses', () => {
    const page = mountPage({
      accounts: TWO_ACCOUNTS,
      isAllFailed: true,
      accountErrors: [
        { accountId: 'a1', label: 'Rijksoverheid', error: new ApiError(404, null, 'x') },
        { accountId: 'a2', label: 'Gemeente', error: new ApiError(502, null, 'x') },
      ],
    });
    expect(page.get('nldd-banner').attributes('text')).toBe('Mattermost is niet bereikbaar.');
  });

  it('keeps earlier items under the banner when a refetch fails', () => {
    const page = mountPage({
      items: [target('algemeen')],
      isAllFailed: true,
      accountErrors: [{ accountId: 'a1', label: 'Rijksoverheid', error: new ApiError(502, null, 'x') }],
    });
    expect(page.get('nldd-banner').attributes('variant')).toBe('critical');
    expect(tree(page)).toEqual([['Digitale Overheid', ['algemeen']]]);
  });

  it('names the one failed server and keeps the list of the other', () => {
    const page = mountPage({
      items: [target('algemeen')],
      accounts: TWO_ACCOUNTS,
      accountErrors: [{ accountId: 'a2', label: 'Gemeente', error: new ApiError(502, null, 'x') }],
    });
    expect(page.get('nldd-banner').attributes('variant')).toBe('warning');
    expect(page.get('nldd-banner').attributes('text')).toContain('Gemeente');
    expect(tree(page)).toEqual([['Digitale Overheid', ['algemeen']]]);
  });

  it.each([[true, 1], [false, 0]])('focuses the field only with a fine pointer (%s)', (fine, times) => {
    stubPointer(fine);
    const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(() => {});
    mountPage();
    expect(focus).toHaveBeenCalledTimes(times);
  });
});

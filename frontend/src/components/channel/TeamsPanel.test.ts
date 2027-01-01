import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick, ref } from 'vue';
import type { Router } from 'vue-router';

vi.mock('../PageShell.vue', () => ({
  default: { name: 'PageShell', props: ['title'], template: '<main><slot /></main>' },
}));

import { ApiError } from '../../api/client';
import type { AllTargetsState } from '../../api/mmCompose';
import { groupChannels } from '../../lib/channelGroups';
import TeamsPanel from './TeamsPanel.vue';
import {
  channelRouter,
  GROUP,
  NOOR,
  ON_A2,
  OPS,
  target,
  targetsState,
  TWO_ACCOUNTS,
  unreadIn,
} from './testTargets';
import { PAGE_SIZE } from '../../composables/useMoreRows';

const TAB_KEY = 'waggle:postvak-server-tab-v1';

let router: Router;

/** Keeps the query and the number of matches, as routes/Kanalen.vue does. */
function mountPanel(state: Partial<AllTargetsState> = {}, props: Record<string, unknown> = {}) {
  const targets = targetsState(state);
  const Host = defineComponent({
    components: { TeamsPanel },
    setup: () => ({
      query: ref(''),
      limit: ref(PAGE_SIZE),
      props: {
        targets,
        groups: groupChannels(targets.items, targets.accounts),
        arranging: [],
        unread: unreadIn(),
        isPage: false,
        isOpened: true,
        canHide: false,
        hiddenPanels: [],
        ...props,
      },
    }),
    template: '<TeamsPanel v-bind="props" v-model:query="query" v-model:limit="limit" />',
  });
  return mount(Host, { attachTo: document.body, global: { plugins: [router] } });
}

type Panel = ReturnType<typeof mountPanel>;

const field = (panel: Panel) => panel.get('nldd-search-field').element;

// Dispatched on the field itself: it carries the listener.
async function emitOnField(panel: Panel, type: 'input' | 'search', value: string) {
  field(panel).dispatchEvent(new CustomEvent(type, { detail: { value } }));
  await nextTick();
}

function names(panel: Panel) {
  return panel.findAll('nldd-text-cell').map((c) => c.attributes('text'));
}

function supporting(panel: Panel) {
  return panel.findAll('nldd-text-cell').map((c) => c.attributes('supporting-text'));
}

function hrefs(panel: Panel) {
  return panel.findAll('nldd-list-item').map((i) => i.attributes('href'));
}

function avatar(panel: Panel, label: string) {
  return panel.findAll('nldd-list-item')
    .find((row) => row.get('nldd-text-cell').attributes('text') === label)!
    .get('nldd-avatar');
}

async function chooseTab(panel: Panel, accountId: string) {
  const item = panel.get(`nldd-tab-bar-item[data-account-id="${accountId}"]`).element;
  panel.get('nldd-tab-bar').element.dispatchEvent(new CustomEvent('tab-change', { detail: { item } }));
  await nextTick();
}

function tabs(panel: Panel) {
  return panel.findAll('nldd-tab-bar-item').map((t) => [t.attributes('text'), t.attributes('current')]);
}

function arrowDown(panel: Panel, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true, ...init });
  field(panel).dispatchEvent(event);
  return event;
}

function stubPointer(fine: boolean) {
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: fine } as MediaQueryList);
}

const more = (panel: Panel) => panel.find('nldd-button[text="Toon meer"]');
const dialog = (panel: Panel) => panel.get('nldd-inline-dialog[slot="empty"]');

enableAutoUnmount(afterEach);

describe('TeamsPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    router = channelRouter();
    stubPointer(false);
  });

  it('is the panel after the menu, and the page Kanalen where that is all there is', () => {
    const items = [target('algemeen')];
    const panel = mountPanel({ items });
    expect(panel.get('nldd-page').attributes('slot')).toBe('primary-sidebar');
    expect(panel.get('nldd-top-title-bar').attributes('text')).toBe('Teams');

    const page = mountPanel({ items }, { isPage: true });
    expect(page.find('nldd-page').exists()).toBe(false);
    expect(page.get('main h1').text()).toBe('Kanalen');
  });

  it('lists the teams, with the direct messages last', () => {
    const panel = mountPanel({ items: [NOOR, target('algemeen'), GROUP, target('ops', OPS)] });

    expect(panel.get('nldd-list').attributes('accessible-label')).toBe('Teams');
    expect(names(panel)).toEqual(['Beheer en Operatie', 'Digitale Overheid', 'Directe berichten']);
    expect(hrefs(panel)).toEqual(['/kanalen/a1/team/t2', '/kanalen/a1/team/t1', '/kanalen/a1/team/dm']);
    expect(more(panel).exists()).toBe(false);
  });

  it('marks the team and the channel that are open beside it', async () => {
    const items = [target('algemeen'), target('ops', OPS)];
    const groups = groupChannels(items, targetsState().accounts);
    const panel = mountPanel({ items }, { groups, openGroup: groups[1], openChannel: items[0] });
    const current = () => panel.findAll('nldd-list-item[current]').map((i) => i.get('nldd-text-cell').attributes('text'));

    expect(current()).toEqual(['Digitale Overheid']);
    await emitOnField(panel, 'input', 'al');
    expect(current()).toEqual(['algemeen']);
  });

  it('names the server of a team only when there is more than one', () => {
    const items = [target('gedeeld'), target('gedeeld', ON_A2)];
    const panel = mountPanel({ items, accounts: TWO_ACCOUNTS });
    expect(supporting(panel)).toEqual(['Rijksoverheid', 'Gemeente']);
    expect(hrefs(panel)).toEqual(['/kanalen/a1/team/t1', '/kanalen/a2/team/t1']);

    expect(supporting(mountPanel({ items: [target('gedeeld')] }))).toEqual([undefined]);
  });

  it('shows the logo of a team, with its initials for when it has none', () => {
    const panel = mountPanel({
      items: [target('algemeen'), target('los', { team_id: '', team_display_name: null }), NOOR],
    });

    expect(avatar(panel, 'Digitale Overheid').attributes()).toMatchObject({
      src: '/api/mm/team-image/t1?account_id=a1', initials: 'DO',
    });
    expect(avatar(panel, 'Overige kanalen').attributes()).toMatchObject({ icon: 'message-rectangle-text' });
    expect(avatar(panel, 'Directe berichten').attributes()).toMatchObject({ icon: 'person-2' });
    for (const label of ['Overige kanalen', 'Directe berichten']) {
      expect(avatar(panel, label).attributes('src')).toBeUndefined();
      expect(avatar(panel, label).attributes('initials')).toBeUndefined();
    }
    // The name stands beside every one of them.
    expect(panel.findAll('nldd-avatar').every((a) => a.attributes('decorative') !== undefined)).toBe(true);
  });

  it('escapes the ids in the address of a logo', () => {
    const panel = mountPanel({
      items: [target('algemeen', { team_id: 't/1', accountId: 'a&1' })],
      accounts: [{ id: 'a&1', label: 'Rijksoverheid' }],
    });
    expect(panel.get('nldd-avatar').attributes('src')).toBe('/api/mm/team-image/t%2F1?account_id=a%261');
  });

  describe('the search', () => {
    it('goes through every team, on every word, and ranks people first', async () => {
      const panel = mountPanel({ items: [target('noordzee'), target('algemeen'), NOOR, GROUP] });
      await emitOnField(panel, 'input', ' NOOR ');
      expect(names(panel)).toEqual(['Noor Bakker', 'Noor, Sam', 'noordzee']);
      expect(supporting(panel)).toEqual(['@noor', 'Groepsgesprek', 'Digitale Overheid']);
      expect(hrefs(panel)).toEqual(['/kanalen/a1/dm-1', '/kanalen/a1/gm-1', '/kanalen/a1/noordzee']);
      expect(panel.findAll('nldd-icon-cell').map((cell) => cell.attributes('icon')))
        .toEqual(['person', 'person-2', 'message-rectangle-text']);

      await emitOnField(panel, 'input', 'noor bak');
      expect(names(panel)).toEqual(['Noor Bakker']);
      await emitOnField(panel, 'input', '');
      expect(names(panel)).toEqual(['Digitale Overheid', 'Directe berichten']);
    });

    it('reads "@noor" as "noor": the row shows the username with an "@" it does not carry', async () => {
      const panel = mountPanel({ items: [target('algemeen'), target('noordzee'), NOOR] });
      await emitOnField(panel, 'input', '@noor');
      expect(names(panel)).toEqual(['Noor Bakker', 'noordzee']);
      await emitOnField(panel, 'input', '@noor @bak');
      expect(names(panel)).toEqual(['Noor Bakker']);
    });

    it('calls a direct conversation without a username just that', async () => {
      const panel = mountPanel({ items: [{ ...NOOR, username: null }] });
      await emitOnField(panel, 'input', 'noor');
      expect(supporting(panel)).toEqual(['Direct bericht']);
    });

    it('names the server on every match when there is more than one', async () => {
      const panel = mountPanel({ items: [target('gedeeld'), target('gedeeld', ON_A2)], accounts: TWO_ACCOUNTS });
      await emitOnField(panel, 'input', 'gedeeld');
      expect(supporting(panel)).toEqual(['Digitale Overheid, Rijksoverheid', 'Digitale Overheid, Gemeente']);
    });

    it('opens the first match on Enter', async () => {
      const panel = mountPanel({ items: [target('algemeen'), NOOR] });
      await emitOnField(panel, 'input', 'noor');
      await emitOnField(panel, 'search', 'noor');
      await flushPromises();
      expect(router.currentRoute.value.path).toBe('/kanalen/a1/dm-1');
    });

    // Going there would take the page to its top.
    it('stays where it is for the channel that is open', async () => {
      const push = vi.spyOn(router, 'push');
      const panel = mountPanel({ items: [target('algemeen'), NOOR] }, { openChannel: NOOR });
      await emitOnField(panel, 'input', 'noor');
      await emitOnField(panel, 'search', 'noor');
      await panel.get('nldd-list-item').trigger('click');
      expect(push).not.toHaveBeenCalled();
    });

    it.each(['', '  ', 'zzz'])('does nothing on Enter without a match (%j)', async (value) => {
      const push = vi.spyOn(router, 'push');
      const panel = mountPanel({ items: [target('algemeen')] });
      await emitOnField(panel, 'input', value);
      await emitOnField(panel, 'search', value);
      expect(push).not.toHaveBeenCalled();
    });

    it('shows 100 matches at a time and starts over on a new query', async () => {
      const panel = mountPanel({ items: Array.from({ length: 250 }, (_, i) => target(`kanaal-${i}`)) });
      await emitOnField(panel, 'input', 'kanaal');
      expect(names(panel)).toHaveLength(100);
      await more(panel).trigger('click');
      expect(names(panel)).toHaveLength(200);

      await emitOnField(panel, 'input', 'kanaal-');
      expect(names(panel)).toHaveLength(100);

      await more(panel).trigger('click');
      await more(panel).trigger('click');
      expect(names(panel)).toHaveLength(250);
      expect(more(panel).exists()).toBe(false);
    });

    it('moves focus to the first new match after "Toon meer"', async () => {
      const panel = mountPanel({ items: Array.from({ length: 150 }, (_, i) => target(`kanaal-${i}`)) });
      await emitOnField(panel, 'input', 'kanaal');
      await more(panel).trigger('click');
      await nextTick();
      expect(document.activeElement).toBe(panel.findAll('nldd-list-item')[100].element);
    });
  });

  it.each([['', '/kanalen/a1/team/t1'], ['alg', '/kanalen/a1/algemeen']])(
    'keeps a plain click in the app and leaves a cmd-click to the link (query %j)',
    async (query, path) => {
      const push = vi.spyOn(router, 'push');
      const panel = mountPanel({ items: [target('algemeen')] });
      await emitOnField(panel, 'input', query);
      const row = panel.get('nldd-list-item').element;

      const modified = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
      row.dispatchEvent(modified);
      expect(modified.defaultPrevented).toBe(false);
      expect(push).not.toHaveBeenCalled();

      const plain = new MouseEvent('click', { bubbles: true, cancelable: true });
      row.dispatchEvent(plain);
      expect(plain.defaultPrevented).toBe(true);
      await flushPromises();
      expect(router.currentRoute.value.path).toBe(path);
    },
  );

  describe('for a screen reader', () => {
    const status = (panel: Panel) => panel.get('[role="status"]').text();

    it('says how many rows a query leaves, and says nothing without one', async () => {
      const panel = mountPanel({ items: [target('noordzee'), target('algemeen'), NOOR] });
      expect(status(panel)).toBe('');

      await emitOnField(panel, 'input', 'noor');
      expect(status(panel)).toBe('2 kanalen en gesprekken');
      await emitOnField(panel, 'input', 'alg');
      expect(status(panel)).toBe('1 kanaal of gesprek');
      await emitOnField(panel, 'input', 'zzz');
      expect(status(panel)).toBe('Geen kanaal of gesprek gevonden voor "zzz".');
      await emitOnField(panel, 'input', '');
      expect(status(panel)).toBe('');
    });

    it('waits for a server that has not answered yet', async () => {
      const panel = mountPanel({
        items: [target('algemeen')],
        accounts: TWO_ACCOUNTS,
        isPartial: true,
        pendingAccountIds: ['a2'],
      });
      await emitOnField(panel, 'input', 'alg');
      expect(names(panel)).toEqual(['algemeen']);
      expect(status(panel)).toBe('');
    });

    it('is there before the first list is, so its first text is spoken', () => {
      expect(status(mountPanel({ isLoading: true }))).toBe('');
      expect(status(mountPanel({ hasNoAccount: true, accounts: [] }))).toBe('');
    });
  });

  describe('with more than one server', () => {
    const items = [
      target('algemeen'),
      NOOR,
      target('gedeeld'),
      target('gedeeld', ON_A2),
      target('raad', { ...ON_A2, ...OPS }),
    ];
    const two = (state: Partial<AllTargetsState> = {}) => mountPanel({ items, accounts: TWO_ACCOUNTS, ...state });

    it('has no tabs with one server', () => {
      const panel = mountPanel({ items: [target('algemeen')] });
      expect(panel.find('nldd-tab-bar').exists()).toBe(false);
      expect(panel.find('[role="tabpanel"]').exists()).toBe(false);
    });

    it('offers a tab per server, with every server first', () => {
      const panel = two();
      expect(panel.get('nldd-tab-bar').attributes('accessible-label')).toBe('Servers');
      expect(tabs(panel)).toEqual([
        ['Alle servers', 'true'], ['Rijksoverheid', undefined], ['Gemeente', undefined],
      ]);
      expect(names(panel)).toEqual([
        'Digitale Overheid', 'Directe berichten', 'Beheer en Operatie', 'Digitale Overheid',
      ]);
    });

    it('shows one server under its tab and no longer names it', async () => {
      const panel = two();
      await chooseTab(panel, 'a2');

      expect(tabs(panel)).toEqual([
        ['Alle servers', undefined], ['Rijksoverheid', undefined], ['Gemeente', 'true'],
      ]);
      expect(names(panel)).toEqual(['Beheer en Operatie', 'Digitale Overheid']);
      expect(supporting(panel).filter(Boolean)).toEqual([]);
      expect(localStorage.getItem(TAB_KEY)).toBe('a2');

      await chooseTab(panel, '');
      expect(names(panel)).toHaveLength(4);
      expect(localStorage.getItem(TAB_KEY)).toBeNull();
    });

    it('searches within the chosen server only', async () => {
      const panel = two();
      await chooseTab(panel, 'a2');
      await emitOnField(panel, 'input', 'gedeeld');
      expect(hrefs(panel)).toEqual(['/kanalen/a2/gedeeld']);
      expect(supporting(panel)).toEqual(['Digitale Overheid']);

      await emitOnField(panel, 'input', 'noor');
      expect(dialog(panel).attributes('text')).toBe('Geen kanaal of gesprek gevonden voor "noor" op Gemeente.');
      expect(dialog(panel).attributes('supporting-text'))
        .toBe('Probeer een ander woord, of kijk onder "Alle servers".');
    });

    it('starts the matches over when another server is chosen', async () => {
      const many = Array.from({ length: 150 }, (_, i) => target(`kanaal-${i}`));
      const panel = two({ items: [...many, target('kanaal-x', ON_A2)] });
      await emitOnField(panel, 'input', 'kanaal');
      await more(panel).trigger('click');
      expect(names(panel)).toHaveLength(151);

      await chooseTab(panel, 'a1');
      expect(names(panel)).toHaveLength(100);
    });

    it('opens on the server chosen last time, here or in the Postvak', () => {
      localStorage.setItem(TAB_KEY, 'a2');
      const panel = two();
      expect(tabs(panel).map(([, current]) => current)).toEqual([undefined, undefined, 'true']);
      expect(names(panel)).toEqual(['Beheer en Operatie', 'Digitale Overheid']);
    });

    it('falls back to every server when the remembered one is gone, without forgetting it', () => {
      localStorage.setItem(TAB_KEY, 'weg');
      const panel = two();
      expect(tabs(panel)[0]).toEqual(['Alle servers', 'true']);
      expect(names(panel)).toHaveLength(4);
      expect(localStorage.getItem(TAB_KEY)).toBe('weg');
    });

    it('says a server without channels has none', async () => {
      const panel = two({ items: [target('algemeen')] });
      await chooseTab(panel, 'a2');
      expect(dialog(panel).attributes('text')).toBe('Geen kanalen of gesprekken gevonden op Gemeente.');
    });

    describe('when a server did not load', () => {
      const down = (accountId: string, label: string) =>
        ({ accountId, label, error: new ApiError(502, null, 'x') });
      const NOT_LOADED = 'De kanalen en gesprekken op Gemeente konden niet worden geladen.';

      it('says so under its tab instead of calling it empty, and offers a retry', async () => {
        const refetch = vi.fn();
        localStorage.setItem(TAB_KEY, 'a2');
        const panel = two({ items: [target('algemeen')], accountErrors: [down('a2', 'Gemeente')], refetch });

        expect(panel.get('nldd-banner').attributes('text')).toBe('Kon geen verbinding maken met Gemeente.');
        expect(dialog(panel).attributes('text')).toBe(NOT_LOADED);
        await emitOnField(panel, 'input', 'x');
        expect(dialog(panel).attributes('text')).toBe(NOT_LOADED);
        expect(dialog(panel).attributes('supporting-text')).toBeUndefined();

        await dialog(panel).get('nldd-button[slot="actions"]').trigger('click');
        expect(refetch).toHaveBeenCalledOnce();
      });

      it('still says the others are shown under the tab of one that did load', async () => {
        const panel = two({ items: [target('algemeen')], accountErrors: [down('a2', 'Gemeente')] });
        await chooseTab(panel, 'a1');
        expect(panel.get('nldd-banner').attributes('text'))
          .toBe('Kon geen verbinding maken met Gemeente. De andere account(s) worden wel getoond.');
        expect(names(panel)).toEqual(['Digitale Overheid']);
      });

      it('keeps the earlier channels of a server whose refetch failed', async () => {
        const panel = two({ accountErrors: [down('a2', 'Gemeente')] });
        await chooseTab(panel, 'a2');
        expect(names(panel)).toEqual(['Beheer en Operatie', 'Digitale Overheid']);
      });

      it('leaves the retry to the banner when every server failed', () => {
        localStorage.setItem(TAB_KEY, 'a2');
        const panel = two({
          items: [target('algemeen')],
          isAllFailed: true,
          accountErrors: [down('a1', 'Rijksoverheid'), down('a2', 'Gemeente')],
        });
        expect(dialog(panel).attributes('text')).toBe(NOT_LOADED);
        expect(dialog(panel).find('nldd-button').exists()).toBe(false);
        expect(panel.get('nldd-banner nldd-button').attributes('text')).toBe('Opnieuw proberen');
      });
    });

    it('waits for the chosen server only', async () => {
      const panel = two({ items: [target('algemeen')], isPartial: true, pendingAccountIds: ['a2'] });
      const loading = () => panel.find('nldd-activity-indicator').exists();

      await chooseTab(panel, 'a1');
      expect(names(panel)).toEqual(['Digitale Overheid']);
      expect(loading()).toBe(false);
      await emitOnField(panel, 'input', 'zzz');
      expect(dialog(panel).attributes('text')).toBe('Geen kanaal of gesprek gevonden voor "zzz" op Rijksoverheid.');
      expect(loading()).toBe(false);

      await chooseTab(panel, 'a2');
      expect(panel.find('nldd-inline-dialog').exists()).toBe(false);
      expect(panel.get('nldd-activity-indicator').attributes('text')).toBe('Kanalen laden...');
    });

    it('names what is under the tabs after the chosen one', async () => {
      const panel = two();
      const tabId = (accountId: string) =>
        panel.get(`nldd-tab-bar-item[data-account-id="${accountId}"]`).attributes('id');
      const content = panel.get('[role="tabpanel"]');

      expect(content.attributes('aria-labelledby')).toBe(tabId(''));
      expect(panel.findAll('nldd-tab-bar-item').every((t) => t.attributes('controls') === content.attributes('id')))
        .toBe(true);
      await chooseTab(panel, 'a2');
      expect(content.attributes('aria-labelledby')).toBe(tabId('a2'));
      expect(content.find('nldd-search-field').exists()).toBe(true);
      expect(content.find('nldd-list').exists()).toBe(true);
    });
  });

  describe('arrow down in the search field', () => {
    it('goes to the first team, and to the first match', async () => {
      const panel = mountPanel({ items: [target('algemeen'), target('alfa'), target('ops', OPS)] });
      const first = () => panel.get('nldd-list-item').element;

      expect(arrowDown(panel).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(first());

      await emitOnField(panel, 'input', 'al');
      arrowDown(panel);
      expect(document.activeElement).toBe(first());
    });

    it.each([
      ['with Shift', { shiftKey: true }],
      ['with Alt', { altKey: true }],
      ['with Ctrl', { ctrlKey: true }],
      ['with Cmd', { metaKey: true }],
      ['while composing', { isComposing: true }],
      ['when it is another key', { key: 'ArrowUp' }],
    ])('is left alone %s', (_, init) => {
      const panel = mountPanel({ items: [target('algemeen')] });
      expect(arrowDown(panel, init).defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(document.body);
    });

    it('is left alone without a row to go to', async () => {
      const panel = mountPanel({ items: [target('algemeen')] });
      await emitOnField(panel, 'input', 'zzz');
      expect(arrowDown(panel).defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(document.body);
    });
  });

  it('keeps loading under the list while another server has not answered', async () => {
    const panel = mountPanel({
      items: [target('algemeen')],
      accounts: TWO_ACCOUNTS,
      isPartial: true,
      pendingAccountIds: ['a2'],
    });
    const indicator = () => panel.get('nldd-activity-indicator').attributes('text');
    expect(names(panel)).toEqual(['Digitale Overheid']);
    expect(indicator()).toBe('Kanalen laden...');

    await emitOnField(panel, 'input', 'zzz');
    expect(names(panel)).toEqual([]);
    expect(panel.find('nldd-inline-dialog').exists()).toBe(false);
    expect(indicator()).toBe('Kanalen laden...');
  });

  it('shows that it is loading instead of an empty list', () => {
    const panel = mountPanel({ isLoading: true });
    expect(panel.get('nldd-activity-indicator').attributes('text')).toBe('Kanalen laden...');
    expect(panel.find('nldd-list').exists()).toBe(false);
    expect(panel.find('nldd-search-field').exists()).toBe(true);
  });

  it('tells an empty account apart from a query without matches', async () => {
    const panel = mountPanel();
    expect(dialog(panel).attributes('text')).toBe('Geen kanalen of gesprekken gevonden.');
    expect(dialog(panel).attributes('supporting-text')).toBeUndefined();

    await emitOnField(panel, 'input', 'zzz');
    expect(dialog(panel).attributes('text')).toBe('Geen kanaal of gesprek gevonden voor "zzz".');
    expect(dialog(panel).attributes('supporting-text')).toBe('Probeer een ander woord.');
  });

  it('leaves a missing account to the status banner', () => {
    const panel = mountPanel({ hasNoAccount: true, accounts: [] });
    expect(panel.find('nldd-search-field').exists()).toBe(false);
    expect(panel.find('nldd-list').exists()).toBe(false);
  });

  it.each([
    [new ApiError(502, null, 'x'), 'Mattermost is niet bereikbaar.'],
    [new ApiError(429, null, 'x'), 'Mattermost limiteert onze aanvragen. Probeer het over een paar minuten opnieuw.'],
    [new ApiError(401, null, 'x'), 'Kanalen en gesprekken kunnen niet worden geladen tot de Mattermost-koppeling is hersteld.'],
    // Once the sync has marked the token expired the server answers 404.
    [new ApiError(404, null, 'mattermost not linked'), 'Kanalen en gesprekken kunnen niet worden geladen tot de Mattermost-koppeling is hersteld.'],
  ])('says why nothing loaded (%#) and offers a retry', async (error, text) => {
    const refetch = vi.fn();
    const panel = mountPanel({
      isAllFailed: true,
      accountErrors: [{ accountId: 'a1', label: 'Rijksoverheid', error }],
      refetch,
    });
    expect(panel.get('nldd-banner').attributes('text')).toBe(text);
    expect(panel.find('nldd-list').exists()).toBe(false);
    await panel.get('nldd-button').trigger('click');
    expect(refetch).toHaveBeenCalledOnce();
  });

  it('blames the link only when every server refuses', () => {
    const panel = mountPanel({
      accounts: TWO_ACCOUNTS,
      isAllFailed: true,
      accountErrors: [
        { accountId: 'a1', label: 'Rijksoverheid', error: new ApiError(404, null, 'x') },
        { accountId: 'a2', label: 'Gemeente', error: new ApiError(502, null, 'x') },
      ],
    });
    expect(panel.get('nldd-banner').attributes('text')).toBe('Mattermost is niet bereikbaar.');
  });

  it('keeps earlier items under the banner when a refetch fails', () => {
    const panel = mountPanel({
      items: [target('algemeen')],
      isAllFailed: true,
      accountErrors: [{ accountId: 'a1', label: 'Rijksoverheid', error: new ApiError(502, null, 'x') }],
    });
    expect(panel.get('nldd-banner').attributes('variant')).toBe('critical');
    expect(names(panel)).toEqual(['Digitale Overheid']);
  });

  it('names the one failed server and keeps the list of the other', () => {
    const panel = mountPanel({
      items: [target('algemeen')],
      accounts: TWO_ACCOUNTS,
      accountErrors: [{ accountId: 'a2', label: 'Gemeente', error: new ApiError(502, null, 'x') }],
    });
    expect(panel.get('nldd-banner').attributes('variant')).toBe('warning');
    expect(panel.get('nldd-banner').attributes('text')).toContain('Gemeente');
    expect(names(panel)).toEqual(['Digitale Overheid']);
  });

  it.each([
    ['with a fine pointer', true, {}, 'NLDD-SEARCH-FIELD'],
    ['but not where a keyboard would cover the list', false, {}, 'BODY'],
    ['but not beside what was opened', true, { isOpened: false }, 'BODY'],
  ])('starts in the search field %s', async (_, fine, props, focused) => {
    stubPointer(fine);
    mountPanel({}, props);
    await flushPromises();
    expect(document.activeElement?.tagName).toBe(focused);
  });
});

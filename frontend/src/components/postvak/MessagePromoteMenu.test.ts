import { flushPromises, mount } from '@vue/test-utils';
import { ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { promote, settings } = vi.hoisted(() => ({ promote: vi.fn(), settings: { desktopApp: false } }));

vi.mock('../../api/promote', () => ({ usePromotePost: () => ({ mutateAsync: promote }) }));
vi.mock('../../stores/copyLink', () => ({ copyMmLink: vi.fn() }));
vi.mock('../notifications', () => ({ notificationBus: { add: vi.fn() } }));
// The "Openen in Mattermost" item reads the desktop-app preference.
vi.mock('../../api/hooks', () => ({
  useSettings: () => ({ data: ref({ open_links_in_desktop_app: settings.desktopApp }) }),
}));

import { copyMmLink } from '../../stores/copyLink';
import { notificationBus } from '../notifications';

import MessagePromoteMenu from './MessagePromoteMenu.vue';

const props = {
  accountId: 'a1',
  channelId: 'c1',
  postId: 'p1',
  permalink: 'https://mm.example.org/rijk/pl/p1',
};

function select(wrapper: ReturnType<typeof mount>, value: string): void {
  const item = wrapper.find(`nldd-menu-item[value="${value}"]`).element;
  const event = new CustomEvent('select', { bubbles: true });
  Object.defineProperty(event, 'target', { value: item });
  wrapper.find('nldd-menu').element.dispatchEvent(event);
}

function message(): string {
  return vi.mocked(notificationBus.add).mock.calls[0]![0].message;
}

// TimePresetPicker teleports its content into <body>, so the "Bubble up" path
// has to look outside the wrapper for it.
function firstPresetButton(): HTMLElement | undefined {
  return Array.from(document.querySelectorAll('[role="dialog"] [data-menu-item]'))[0] as
    | HTMLElement
    | undefined;
}

beforeEach(() => {
  vi.clearAllMocks();
  settings.desktopApp = false;
  promote.mockResolvedValue({ created: true, card: { id: 'card-1' } });
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('MessagePromoteMenu', () => {
  // The same link the `m` shortcut opens: it carries data-mm-open, which is how
  // that key finds the focused message's link (see shortcuts.ts).
  it('offers the message in Mattermost, as a real link', () => {
    const w = mount(MessagePromoteMenu, { props });

    const item = w.find('[data-testid="message-open-mm"]');
    expect(item.exists()).toBe(true);
    expect(item.attributes('href')).toBe('https://mm.example.org/rijk/pl/p1');
    expect(item.attributes('data-mm-open')).toBeDefined();
    // A menu item would show the key inline; shortcuts live in tooltips only.
    expect(item.attributes('shortcut')).toBeUndefined();

    w.unmount();
  });

  // The desktop app opens in place, as openMmLink does for the `m` shortcut.
  it('opens a web link in a new tab and the desktop app in place', () => {
    const web = mount(MessagePromoteMenu, { props });
    expect(web.get('[data-testid="message-open-mm"]').attributes('target')).toBe('_blank');
    web.unmount();

    settings.desktopApp = true;
    const app = mount(MessagePromoteMenu, { props });
    const item = app.get('[data-testid="message-open-mm"]');
    expect(item.attributes('href')).toBe('mattermost://mm.example.org/rijk/pl/p1');
    expect(item.attributes('target')).toBeUndefined();
    app.unmount();
  });

  it('copies the link without putting the message on a list', () => {
    const wrapper = mount(MessagePromoteMenu, { props });

    select(wrapper, 'copy-link');
    expect(copyMmLink).toHaveBeenCalledExactlyOnceWith(props.permalink);
    expect(promote).not.toHaveBeenCalled();
  });

  it('offers neither link when there is no permalink', () => {
    const wrapper = mount(MessagePromoteMenu, { props: { ...props, permalink: null } });

    expect(wrapper.find('[data-testid="message-open-mm"]').exists()).toBe(false);
    expect(wrapper.find('[value="copy-link"]').exists()).toBe(false);
  });

  it('sends a stage with the task list and none with the reading list', async () => {
    const wrapper = mount(MessagePromoteMenu, { props });

    select(wrapper, 'todo-doe-nu');
    await flushPromises();
    expect(promote.mock.calls[0]![0].destination).toEqual({ track: 'todo', stage: 'doe-nu' });

    select(wrapper, 'todo-backlog');
    await flushPromises();
    expect(promote.mock.calls[1]![0].destination).toEqual({ track: 'todo', stage: 'backlog' });

    select(wrapper, 'reading-list');
    await flushPromises();
    expect(promote.mock.calls[2]![0].destination).toEqual({ track: 'reading_list' });
  });

  it('says a card already existed instead of succeeding silently', async () => {
    promote.mockResolvedValue({ created: false, card: { id: 'card-1' } });
    const wrapper = mount(MessagePromoteMenu, { props });

    select(wrapper, 'todo-doe-nu');
    await flushPromises();
    expect(message()).toContain('had al een kaart');
    expect(message()).toContain('Doe nu');
  });

  it('says so when the promote fails', async () => {
    promote.mockRejectedValue(new Error('nope'));
    const wrapper = mount(MessagePromoteMenu, { props });

    select(wrapper, 'todo-doe-nu');
    await flushPromises();
    expect(message()).toContain('mislukt');
    expect(wrapper.emitted('promoted')).toBeUndefined();
  });

  it('hands out the card it made or moved', async () => {
    const wrapper = mount(MessagePromoteMenu, { props });
    select(wrapper, 'todo-doe-nu');
    await flushPromises();
    expect(wrapper.emitted('promoted')).toEqual([[{ id: 'card-1' }]]);
  });

  it('opens the shared time picker for bubble-up instead of promoting right away', async () => {
    const wrapper = mount(MessagePromoteMenu, { props, attachTo: document.body });

    select(wrapper, 'bubble-up');
    await wrapper.vm.$nextTick();

    expect(promote.mock.calls).toHaveLength(0);
    expect(wrapper.find('nldd-menu').exists()).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
  });

  it('promotes to the task list with the chosen bubble-up time', async () => {
    const wrapper = mount(MessagePromoteMenu, { props, attachTo: document.body });

    select(wrapper, 'bubble-up');
    await wrapper.vm.$nextTick();
    const preset = firstPresetButton();
    expect(preset).toBeTruthy();
    preset!.click();
    await flushPromises();

    expect(promote.mock.calls[0]![0].destination).toEqual({ track: 'todo', stage: 'doe-nu' });
    expect(promote.mock.calls[0]![0].bubbleUpAt).toBeTruthy();
    expect(message()).toContain('Doe nu');
    expect(wrapper.emitted('promoted')).toEqual([[{ id: 'card-1' }]]);
  });

  it('closing the time picker without a pick does not promote', async () => {
    const wrapper = mount(MessagePromoteMenu, { props, attachTo: document.body });

    select(wrapper, 'bubble-up');
    await wrapper.vm.$nextTick();
    document.querySelector('[role="dialog"]')!.dispatchEvent(new CustomEvent('close'));
    await wrapper.vm.$nextTick();

    expect(promote.mock.calls).toHaveLength(0);
    expect(wrapper.find('nldd-menu').exists()).toBe(true);
  });
});

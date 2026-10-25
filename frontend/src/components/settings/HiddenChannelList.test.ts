import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref, type Ref } from 'vue';

import type { TriageChannelRule } from '../../types/api';

const { setTriage, clearTriage, showStatusNotification, rules } = vi.hoisted(() => ({
  setTriage: vi.fn(),
  clearTriage: vi.fn(),
  showStatusNotification: vi.fn(),
  rules: {} as {
    data: Ref<{ items: TriageChannelRule[] } | undefined>;
    isPending: Ref<boolean>;
    isError: Ref<boolean>;
  },
}));

vi.mock('../../api/unread', () => ({
  useTriageRules: () => rules,
  useSetTriage: () => ({ mutateAsync: setTriage }),
  useClearTriage: () => ({ mutateAsync: clearTriage }),
}));
vi.mock('../../lib/statusNotification', () => ({ showStatusNotification }));
vi.mock('../notifications', () => ({ notificationBus: { add: vi.fn() } }));

import { notificationBus } from '../notifications';

import HiddenChannelList from './HiddenChannelList.vue';

function deliver(wrapper: ReturnType<typeof mount>, value: string): void {
  const item = wrapper.find(`nldd-menu-item[value="${value}"]`).element;
  const event = new CustomEvent('select', { bubbles: true });
  Object.defineProperty(event, 'target', { value: item });
  // Dispatched on the element that carries the handler: events do not reliably
  // bubble through an nldd-* ancestor in happy-dom.
  wrapper.find('nldd-menu').element.dispatchEvent(event);
}

function rule(overrides: Partial<TriageChannelRule> = {}): TriageChannelRule {
  return {
    channel_id: 'c1',
    priority: 'hidden',
    display_name: 'random',
    channel_type: 'O',
    team_display_name: 'Digitale Overheid',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  rules.data = ref({ items: [] });
  rules.isPending = ref(false);
  rules.isError = ref(false);
  setTriage.mockResolvedValue({});
});

describe('HiddenChannelList', () => {
  it('names each hidden channel with its team', () => {
    rules.data.value = { items: [rule()] };
    const wrapper = mount(HiddenChannelList, { props: { accountId: 'a1', accountLabel: 'Lokale testserver' } });

    const cell = wrapper.find('nldd-text-cell');
    expect(cell.attributes('text')).toBe('random');
    expect(cell.attributes('supporting-text')).toBe('Digitale Overheid');
  });

  it('says why a channel has no name any more', () => {
    rules.data.value = { items: [rule({ display_name: null, team_display_name: null })] };
    const wrapper = mount(HiddenChannelList, { props: { accountId: 'a1', accountLabel: 'Lokale testserver' } });

    const cell = wrapper.find('nldd-text-cell');
    expect(cell.attributes('text')).toBe('Kanaal niet meer gevonden');
    expect(cell.attributes('supporting-text')).toContain('gearchiveerd');
  });

  it.each([
    ['top', 'random staat nu op het Postvak.'],
    ['feed', 'random staat nu in Meelezen.'],
  ])('delivers the channel to %s, and undo hides it again', async (priority, expected) => {
    rules.data.value = { items: [rule()] };
    const wrapper = mount(HiddenChannelList, { props: { accountId: 'a1', accountLabel: 'Lokale testserver' } });

    deliver(wrapper, priority);
    await flushPromises();

    expect(setTriage).toHaveBeenCalledWith({ accountId: 'a1', channelId: 'c1', priority });
    const { message, undo } = showStatusNotification.mock.calls[0][0];
    expect(message).toBe(expected);
    undo();
    expect(setTriage).toHaveBeenLastCalledWith({ accountId: 'a1', channelId: 'c1', priority: 'hidden' });
  });

  it('names the list after its server', () => {
    const wrapper = mount(HiddenChannelList, { props: { accountId: 'a1', accountLabel: 'Lokale testserver' } });

    expect(wrapper.find('nldd-list').attributes('accessible-label')).toBe(
      'Verborgen kanalen op Lokale testserver',
    );
  });

  it('hands focus to the channel that takes the delivered one its place', async () => {
    const second = rule({ channel_id: 'c2', display_name: 'design' });
    rules.data.value = { items: [rule(), second] };
    setTriage.mockImplementation(async () => {
      rules.data.value = { items: [second] };
    });
    const wrapper = mount(HiddenChannelList, {
      props: { accountId: 'a1', accountLabel: 'Lokale testserver' },
      attachTo: document.body,
    });

    deliver(wrapper, 'feed');
    await flushPromises();

    expect(document.activeElement).toBe(wrapper.find('nldd-button').element);
    expect(wrapper.find('nldd-button').attributes('accessible-label')).toBe('design afleveren in');
    wrapper.unmount();
  });

  it('hands focus to the section heading when the last channel leaves', async () => {
    const section = document.createElement('nldd-simple-section');
    section.innerHTML = '<h2>Verborgen kanalen</h2><div></div>';
    document.body.append(section);
    rules.data.value = { items: [rule()] };
    setTriage.mockImplementation(async () => {
      rules.data.value = { items: [] };
    });
    const wrapper = mount(HiddenChannelList, {
      props: { accountId: 'a1', accountLabel: 'Lokale testserver' },
      attachTo: section.querySelector('div')!,
    });

    deliver(wrapper, 'top');
    await flushPromises();

    expect(document.activeElement).toBe(section.querySelector('h2'));
    wrapper.unmount();
    section.remove();
  });

  it('removes the rule of a channel that is gone, and undo hides it again', async () => {
    rules.data.value = { items: [rule({ display_name: null, team_display_name: null })] };
    const wrapper = mount(HiddenChannelList, { props: { accountId: 'a1', accountLabel: 'Lokale testserver' } });

    expect(wrapper.find('nldd-menu').exists()).toBe(false);
    const button = wrapper.find('nldd-button');
    expect(button.attributes('text')).toBe('Verwijderen');
    // Dispatched on the element that carries the handler, as in deliver().
    button.element.dispatchEvent(new Event('click'));
    await flushPromises();

    expect(clearTriage).toHaveBeenCalledWith({ accountId: 'a1', channelId: 'c1' });
    const { message, undo } = showStatusNotification.mock.calls[0][0];
    expect(message).toBe('Het kanaal is uit de lijst verwijderd.');
    undo();
    expect(setTriage).toHaveBeenCalledWith({ accountId: 'a1', channelId: 'c1', priority: 'hidden' });
  });

  it('says a failed delivery failed', async () => {
    rules.data.value = { items: [rule()] };
    setTriage.mockRejectedValue(new Error('boom'));
    const wrapper = mount(HiddenChannelList, { props: { accountId: 'a1', accountLabel: 'Lokale testserver' } });

    deliver(wrapper, 'feed');
    await flushPromises();

    expect(notificationBus.add).toHaveBeenCalledWith({ message: 'Verplaatsen is mislukt.' });
    expect(showStatusNotification).not.toHaveBeenCalled();
  });
});

import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';

const { accounts, rules } = vi.hoisted(() => ({
  accounts: { value: [] as { id: string; label: string; connected: boolean }[] },
  rules: { value: [] as { isPending: boolean; isError: boolean; data?: { items: unknown[] } }[] },
}));

vi.mock('../../api/hooks', () => ({
  useMattermostAccounts: () => ({ mattermostAccounts: ref(accounts.value) }),
}));
vi.mock('../../api/unread', () => ({
  useTriageRulesPerAccount: () => ref(rules.value),
}));
vi.mock('./HiddenChannelList.vue', () => ({
  default: defineComponent({
    props: { accountId: String, accountLabel: String },
    setup: (props) => () => h('div', { class: 'list', 'data-account': props.accountId }),
  }),
}));

import HiddenChannelsPanel from './HiddenChannelsPanel.vue';

const loaded = (count: number) => ({
  isPending: false,
  isError: false,
  data: { items: Array.from({ length: count }, () => ({})) },
});

beforeEach(() => {
  accounts.value = [
    { id: 'a1', label: 'Lokale testserver', connected: true },
    { id: 'a2', label: 'Community-server', connected: true },
  ];
});

describe('HiddenChannelsPanel', () => {
  it('shows one empty message when no server hides anything', () => {
    rules.value = [loaded(0), loaded(0)];
    const wrapper = mount(HiddenChannelsPanel);

    expect(wrapper.findAll('nldd-inline-dialog')).toHaveLength(1);
    expect(wrapper.find('nldd-inline-dialog').attributes('text')).toBe('Je hebt geen kanalen verborgen.');
    expect(wrapper.findAll('.list')).toHaveLength(0);
  });

  it('leaves out a server that hides nothing', () => {
    rules.value = [loaded(0), loaded(2)];
    const wrapper = mount(HiddenChannelsPanel);

    expect(wrapper.findAll('.list').map((l) => l.attributes('data-account'))).toEqual(['a2']);
    expect(wrapper.find('h3').text()).toBe('Community-server');
    expect(wrapper.find('nldd-inline-dialog').exists()).toBe(false);
  });

  it('keeps a server that is still loading or failed, so its state shows', () => {
    rules.value = [{ isPending: true, isError: false }, { isPending: false, isError: true }];
    const wrapper = mount(HiddenChannelsPanel);

    expect(wrapper.findAll('.list')).toHaveLength(2);
  });

  it('names no server when there is only one', () => {
    accounts.value = [{ id: 'a1', label: 'Lokale testserver', connected: true }];
    rules.value = [loaded(1)];
    const wrapper = mount(HiddenChannelsPanel);

    expect(wrapper.findAll('.list')).toHaveLength(1);
    expect(wrapper.find('h3').exists()).toBe(false);
  });

  it('asks to connect an account first when there is none', () => {
    accounts.value = [];
    rules.value = [];
    const wrapper = mount(HiddenChannelsPanel);

    expect(wrapper.text()).toContain('Koppel eerst je Mattermost-account.');
    expect(wrapper.find('nldd-inline-dialog').exists()).toBe(false);
  });
});

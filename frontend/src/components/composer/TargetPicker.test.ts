import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import TargetPicker from './TargetPicker.vue';
import type { Target } from '../../types/api';

vi.mock('../../api/client', () => ({
  api: { get: vi.fn(), post: vi.fn() },
  ApiError: class extends Error {},
}));

import { api } from '../../api/client';

function target(partial: Partial<Target> & Pick<Target, 'kind' | 'display_name'>): Target {
  return {
    channel_id: null,
    channel_type: null,
    team_id: null,
    team_display_name: null,
    mm_user_id: null,
    username: null,
    avatar_version: 0,
    last_viewed_at: 0,
    muted: false,
    last_post_at: 0,
    ...partial,
  };
}

const CHANNELS: Target[] = [
  target({ kind: 'channel', display_name: 'Town Square', channel_id: 'c1', channel_type: 'O', team_display_name: 'Dev' }),
  target({ kind: 'channel', display_name: 'Random', channel_id: 'c2', channel_type: 'O', team_display_name: 'Dev' }),
];
const PEOPLE: Target[] = [
  target({ kind: 'person', display_name: 'Noor Bakker', mm_user_id: 'u-noor', username: 'noor' }),
];

function mountPicker(modelValue: Target | null = null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return mount(TargetPicker, {
    props: { accountId: 'acc-1', modelValue },
    global: { plugins: [[VueQueryPlugin, { queryClient: qc }]] },
    attachTo: document.body,
  });
}

beforeEach(() => {
  (api.get as Mock).mockImplementation((url: string) => {
    if (url.includes('/api/mm/targets')) return Promise.resolve({ items: CHANNELS });
    return Promise.resolve({ items: [] });
  });
  (api.post as Mock).mockImplementation((url: string) => {
    if (url.includes('/api/mm/people')) return Promise.resolve({ items: PEOPLE });
    return Promise.resolve({ items: [] });
  });
});

afterEach(() => {
  vi.clearAllMocks();
  document.body.replaceChildren();
});

describe('TargetPicker', () => {
  it('lists the account targets and filters on input', async () => {
    const wrapper = mountPicker();
    await flushPromises();
    const input = wrapper.get('input[role="combobox"]');
    await input.trigger('focus');
    await flushPromises();

    let options = wrapper.findAll('[role="option"]');
    expect(options.map((o) => o.text())).toEqual(
      expect.arrayContaining([expect.stringContaining('Town Square'), expect.stringContaining('Random')]),
    );

    await input.setValue('town');
    await flushPromises();
    options = wrapper.findAll('[role="option"]');
    const names = options.map((o) => o.text());
    expect(names.some((n) => n.includes('Town Square'))).toBe(true);
    expect(names.some((n) => n.includes('Random'))).toBe(false);
  });

  it('matches every token across the channel name and its team name', async () => {
    (api.get as Mock).mockImplementation((url: string) => {
      if (url.includes('/api/mm/targets')) {
        return Promise.resolve({
          items: [
            target({ kind: 'channel', display_name: 'Off-topic', channel_id: 'ot1', channel_type: 'O', team_display_name: 'Groep X' }),
            target({ kind: 'channel', display_name: 'Off-topic', channel_id: 'ot2', channel_type: 'O', team_display_name: 'Groep Y' }),
          ],
        });
      }
      return Promise.resolve({ items: [] });
    });
    const wrapper = mountPicker();
    await flushPromises();
    const input = wrapper.get('input[role="combobox"]');
    await input.trigger('focus');
    await input.setValue('off topic groep x');
    await flushPromises();
    const names = wrapper.findAll('[role="option"]').map((o) => o.text());
    // Only the Off-topic channel in team "Groep X" matches all four tokens.
    expect(names.filter((n) => n.includes('Off-topic')).length).toBe(1);
    expect(names.some((n) => n.includes('Groep X'))).toBe(true);
    expect(names.some((n) => n.includes('Groep Y'))).toBe(false);
  });

  it('keyboard: ArrowDown activates an option and Enter selects it', async () => {
    const wrapper = mountPicker();
    await flushPromises();
    const input = wrapper.get('input[role="combobox"]');
    await input.trigger('focus');
    await flushPromises();

    await input.trigger('keydown', { key: 'ArrowDown' });
    expect(input.attributes('aria-activedescendant')).toBe('target-option-0');

    await input.trigger('keydown', { key: 'Enter' });
    const emitted = wrapper.emitted('update:modelValue');
    expect(emitted).toBeTruthy();
    expect((emitted![0][0] as Target).channel_id).toBe('c1');
  });

  it('typing surfaces people results for a new DM', async () => {
    const wrapper = mountPicker();
    await flushPromises();
    const input = wrapper.get('input[role="combobox"]');
    await input.setValue('noor');
    // Debounce (250ms) before the people query fires.
    await new Promise((r) => setTimeout(r, 300));
    await flushPromises();
    const names = wrapper.findAll('[role="option"]').map((o) => o.text());
    expect(names.some((n) => n.includes('Noor Bakker'))).toBe(true);
  });

  it('ranks the 1:1 conversation above a more recently viewed group conversation', async () => {
    (api.get as Mock).mockImplementation((url: string) => {
      if (url.includes('/api/mm/targets')) {
        return Promise.resolve({
          items: [
            target({ kind: 'conversation', display_name: 'anne.devries, bert', channel_id: 'g1', channel_type: 'G', last_viewed_at: 9 }),
            target({ kind: 'conversation', display_name: 'Anne de Vries', channel_id: 'd1', channel_type: 'D', username: 'anne.devries', last_viewed_at: 1 }),
          ],
        });
      }
      return Promise.resolve({ items: [] });
    });
    const wrapper = mountPicker();
    await flushPromises();
    const input = wrapper.get('input[role="combobox"]');
    await input.trigger('focus');
    await input.setValue('anne.devries');
    await flushPromises();
    const names = wrapper.findAll('[role="option"]').map((o) => o.text());
    expect(names).toEqual([expect.stringContaining('Anne de Vries'), expect.stringContaining('anne.devries, bert')]);
  });

  it('keeps the active option when a person result ranks above it', async () => {
    (api.get as Mock).mockImplementation((url: string) => {
      if (url.includes('/api/mm/targets')) {
        return Promise.resolve({
          items: [target({ kind: 'channel', display_name: 'Noor team', channel_id: 'c9', channel_type: 'O' })],
        });
      }
      return Promise.resolve({ items: [] });
    });
    const wrapper = mountPicker();
    await flushPromises();
    const input = wrapper.get('input[role="combobox"]');
    await input.trigger('focus');
    await input.setValue('noor');
    await input.trigger('keydown', { key: 'ArrowDown' });
    const before = wrapper.get(`#${input.attributes('aria-activedescendant')}`).text();
    await new Promise((r) => setTimeout(r, 300));
    await flushPromises();
    const after = wrapper.get(`#${input.attributes('aria-activedescendant')}`).text();
    expect(wrapper.findAll('[role="option"]')[0].text()).toContain('Noor Bakker');
    expect(after).toBe(before);
  });

  it('closes the listbox on blur (aria-expanded back to false)', async () => {
    const wrapper = mountPicker();
    await flushPromises();
    const input = wrapper.get('input[role="combobox"]');
    await input.trigger('focus');
    await flushPromises();
    expect(input.attributes('aria-expanded')).toBe('true');
    await input.trigger('blur');
    expect(input.attributes('aria-expanded')).toBe('false');
  });

  it('renders a removable chip when a target is selected', async () => {
    const wrapper = mountPicker(
      target({ kind: 'channel', display_name: 'Town Square', channel_id: 'c1', channel_type: 'O' }),
    );
    await flushPromises();
    expect(wrapper.get('[data-testid="target-chip"]').text()).toContain('Town Square');
    expect(wrapper.find('input[role="combobox"]').exists()).toBe(false);

    await wrapper.get('[data-testid="target-chip"] nldd-icon-button').trigger('click');
    expect(wrapper.emitted('update:modelValue')![0][0]).toBeNull();
  });

  it('keeps the "Aan" group label attached after a target is chosen (no dangling for)', async () => {
    const wrapper = mountPicker(
      target({ kind: 'channel', display_name: 'Town Square', channel_id: 'c1', channel_type: 'O' }),
    );
    await flushPromises();

    const group = wrapper.get('[role="group"]');
    const labelId = group.attributes('aria-labelledby')!;
    const label = wrapper.get(`#${labelId}`);
    expect(label.text()).toBe('Aan');
    // The label is a group label, not a control label: no `for` to dangle now
    // that the combobox input has unmounted.
    expect(label.attributes('for')).toBeUndefined();
    expect(wrapper.find('input[role="combobox"]').exists()).toBe(false);
  });
});

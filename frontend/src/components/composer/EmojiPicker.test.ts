import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();
vi.mock('../../api/client', () => ({ api: { get: (...args: unknown[]) => get(...args) } }));

import EmojiPicker from './EmojiPicker.vue';

function mountPicker(accountId: string | null) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return mount(EmojiPicker, {
    props: { accountId },
    global: { plugins: [[VueQueryPlugin, { queryClient }]] },
    attachTo: document.body,
  });
}

function customLabels(wrapper: ReturnType<typeof mountPicker>): string[] {
  return wrapper.findAll('[data-custom-emoji]').map((b) => b.attributes('aria-label') ?? '');
}

// nldd-search-field is a stub here: it reports a new value in `detail`.
function search(wrapper: ReturnType<typeof mountPicker>, value: string) {
  return wrapper.get('nldd-search-field').trigger('input', { detail: { value } });
}

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue([{ name: 'waggle' }, { name: 'shipit' }, { name: 'partyparrot' }]);
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('EmojiPicker custom emoji', () => {
  it('shows all the server custom emoji as images under "Zelfgemaakte emoji", by name', async () => {
    const wrapper = mountPicker('acc-1');
    await flushPromises();

    expect(get).toHaveBeenCalledWith('/api/mm/emoji/custom?account_id=acc-1', {
      skipAuthRedirect: true,
    });
    expect(wrapper.text()).toContain('Zelfgemaakte emoji');
    expect(customLabels(wrapper)).toEqual(['partyparrot', 'shipit', 'waggle']);
    const img = wrapper.get('[data-custom-emoji] img');
    expect(img.attributes('src')).toBe('/api/mm/emoji/name/partyparrot?account_id=acc-1');
    expect(img.attributes('alt')).toBe('partyparrot');
    expect(img.attributes('loading')).toBe('lazy');
    expect(img.classes()).toContain('custom-emoji');
  });

  it('leaves the category out without an account or without custom emoji', async () => {
    const none = mountPicker(null);
    await flushPromises();
    expect(get).not.toHaveBeenCalled();
    expect(none.text()).not.toContain('Zelfgemaakte emoji');

    get.mockResolvedValue([]);
    const empty = mountPicker('acc-1');
    await flushPromises();
    expect(empty.text()).not.toContain('Zelfgemaakte emoji');
  });

  it('filters the custom emoji locally, without asking the server again', async () => {
    const wrapper = mountPicker('acc-1');
    await flushPromises();

    await search(wrapper, 'ship');
    expect(customLabels(wrapper)).toEqual(['shipit']);
    await search(wrapper, 'Party');
    expect(customLabels(wrapper)).toEqual(['partyparrot']);
    await search(wrapper, 'waggle');
    expect(customLabels(wrapper)).toEqual(['waggle']);
    await flushPromises();

    expect(get).toHaveBeenCalledTimes(1);
  });

  it('ranks a custom prefix hit among the unicode prefix hits', async () => {
    const wrapper = mountPicker('acc-1');
    await flushPromises();
    await search(wrapper, 'par');

    const labels = wrapper.findAll('[role="option"]').map((b) => b.attributes('aria-label'));
    const at = labels.indexOf('partyparrot');
    expect(labels.slice(at - 1, at + 2)).toEqual(['partying_face', 'partyparrot', 'department_store']);
  });

  it('says so when neither kind matches', async () => {
    const wrapper = mountPicker('acc-1');
    await flushPromises();
    await search(wrapper, 'qqqqq');
    expect(wrapper.text()).toContain('Geen resultaten');

    await search(wrapper, 'waggle');
    expect(wrapper.text()).not.toContain('Geen resultaten');
  });

  it('selects a custom emoji by name, without a character', async () => {
    const wrapper = mountPicker('acc-1');
    await flushPromises();
    await wrapper.get('[data-custom-emoji]').trigger('click');
    expect(wrapper.emitted('select')).toEqual([[{ name: 'partyparrot', unicode: null }]]);
  });

  it('still selects a unicode emoji with its character', async () => {
    const wrapper = mountPicker(null);
    await wrapper.get('[role="option"]').trigger('click');
    const [[picked]] = wrapper.emitted('select') as [[{ name: string; unicode: string | null }]];
    expect(picked.unicode).toBeTruthy();
  });
});

describe('EmojiPicker in Dutch', () => {
  it('finds an emoji by a Dutch word, and hands over its English shortcode', async () => {
    const wrapper = mountPicker(null);
    await search(wrapper, 'bedankt');
    await vi.waitFor(() => expect(wrapper.find('[role="option"]').exists()).toBe(true));
    expect(wrapper.get('[role="option"]').attributes('aria-label')).toBe('bedankt, pray');
    await wrapper.get('[role="option"]').trigger('click');
    expect(wrapper.emitted('select')).toEqual([[{ name: 'pray', unicode: '🙏' }]]);
  });
});

import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

const { push, route } = vi.hoisted(() => ({ push: vi.fn(), route: { path: '/' } }));
vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push }),
}));

const count = ref(0);
vi.mock('../composables/useSendProblems', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../composables/useSendProblems')>()),
  useSendProblems: () => ({ count }),
}));

import SendProblemsBanner from './SendProblemsBanner.vue';

describe('SendProblemsBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    count.value = 0;
    route.path = '/';
  });

  it('stays away while every message went out', () => {
    const wrapper = mount(SendProblemsBanner);
    expect(wrapper.find('[data-test="send-problems"]').exists()).toBe(false);
  });

  it.each([
    [1, '1 bericht is niet verzonden.'],
    [3, '3 berichten zijn niet verzonden.'],
  ])('names %i unsent message(s) as a warning', (n, text) => {
    count.value = n;
    const banner = mount(SendProblemsBanner).get('[data-test="send-problems"]');
    expect(banner.attributes('text')).toBe(text);
    expect(banner.attributes('variant')).toBe('warning');
  });

  it('shows on any page, settings included', () => {
    count.value = 1;
    route.path = '/instellingen';
    expect(mount(SendProblemsBanner).find('[data-test="send-problems"]').exists()).toBe(true);
  });

  it('leaves the outbox alone, which lists the rows itself', () => {
    count.value = 1;
    route.path = '/uitgaande-post';
    expect(mount(SendProblemsBanner).find('[data-test="send-problems"]').exists()).toBe(false);
  });

  it('opens the outbox', async () => {
    count.value = 1;
    const wrapper = mount(SendProblemsBanner);
    await wrapper.get('nldd-button').trigger('click');
    expect(push).toHaveBeenCalledWith('/uitgaande-post');
  });
});

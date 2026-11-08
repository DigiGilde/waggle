import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import type { ScheduledPost } from '../types/api';

const { push, route } = vi.hoisted(() => ({ push: vi.fn(), route: { path: '/' } }));
vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push }),
}));

const items = ref<ScheduledPost[]>([]);
vi.mock('../api/outgoingPosts', () => ({
  useScheduledPosts: () => ({ data: ref({ items: items.value }) }),
}));

import { _resetNowForTests } from '../composables/useNow';

const NOW = Date.parse('2026-11-08T10:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

function failed(n: number): void {
  items.value = Array.from({ length: n }, (_, i) => ({ id: `f${i}`, state: 'failed' }) as ScheduledPost);
}

function held(overdueMs: number): ScheduledPost {
  return {
    id: 'h1',
    state: 'scheduled',
    scheduled_at: iso(NOW - overdueMs),
    editing_until: iso(NOW + 60_000),
  } as ScheduledPost;
}

import SendProblemsBanner from './SendProblemsBanner.vue';

describe('SendProblemsBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetNowForTests();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    items.value = [];
    route.path = '/';
  });
  afterEach(() => {
    _resetNowForTests();
    vi.useRealTimers();
  });

  it('stays away while every message went out', () => {
    const wrapper = mount(SendProblemsBanner);
    expect(wrapper.find('[data-test="send-problems"]').exists()).toBe(false);
  });

  it.each([
    [1, '1 bericht is niet verzonden.'],
    [3, '3 berichten zijn niet verzonden.'],
  ])('names %i unsent message(s) as a warning', (n, text) => {
    failed(n);
    const banner = mount(SendProblemsBanner).get('[data-test="send-problems"]');
    expect(banner.attributes('text')).toBe(text);
    expect(banner.attributes('variant')).toBe('warning');
  });

  it('shows on any page, settings included', () => {
    failed(1);
    route.path = '/instellingen';
    expect(mount(SendProblemsBanner).find('[data-test="send-problems"]').exists()).toBe(true);
  });

  it('leaves the outbox alone, which lists the rows itself', () => {
    failed(1);
    route.path = '/uitgaande-post';
    expect(mount(SendProblemsBanner).find('[data-test="send-problems"]').exists()).toBe(false);
  });

  it('opens the outbox', async () => {
    failed(1);
    const wrapper = mount(SendProblemsBanner);
    await wrapper.get('nldd-button').trigger('click');
    expect(push).toHaveBeenCalledWith('/uitgaande-post');
  });

  describe('held edit left open', () => {
    const forgotten = '[data-test="forgotten-edits"]';

    it('names a held post that is long overdue', () => {
      items.value = [held(5 * 60_000)];
      const wrapper = mount(SendProblemsBanner);
      expect(wrapper.find('[data-test="send-problems"]').exists()).toBe(false);
      const banner = wrapper.get(forgotten);
      expect(banner.attributes('text')).toBe(
        '1 bericht wacht op een bewerking die nog openstaat. Sla de bewerking op of annuleer hem.',
      );
      expect(banner.attributes('variant')).toBe('warning');
    });

    it('pluralises', () => {
      items.value = [held(6 * 60_000), { ...held(7 * 60_000), id: 'h2' }];
      expect(mount(SendProblemsBanner).get(forgotten).attributes('text')).toContain(
        '2 berichten wachten op een bewerking die nog openstaat.',
      );
    });

    it('waits until the post is 5 minutes overdue', () => {
      items.value = [held(4 * 60_000)];
      expect(mount(SendProblemsBanner).find(forgotten).exists()).toBe(false);
    });

    it('shows next to the send-problems banner', () => {
      failed(1);
      items.value = [...items.value, held(5 * 60_000)];
      const wrapper = mount(SendProblemsBanner);
      expect(wrapper.find('[data-test="send-problems"]').exists()).toBe(true);
      expect(wrapper.find(forgotten).exists()).toBe(true);
    });

    it('leaves the outbox alone', () => {
      items.value = [held(5 * 60_000)];
      route.path = '/uitgaande-post';
      expect(mount(SendProblemsBanner).find(forgotten).exists()).toBe(false);
    });

    it('opens the outbox', async () => {
      items.value = [held(5 * 60_000)];
      await mount(SendProblemsBanner).get(`${forgotten} nldd-button`).trigger('click');
      expect(push).toHaveBeenCalledWith('/uitgaande-post');
    });
  });
});

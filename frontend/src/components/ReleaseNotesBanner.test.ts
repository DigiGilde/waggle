import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

const settingsData = ref<{ last_seen_release: string | null } | undefined>(undefined);
const putMutate = vi.fn();

vi.mock('../api/hooks', () => ({
  useSettings: () => ({ data: settingsData }),
  usePutSettings: () => ({ mutate: putMutate }),
}));

// Only the file loading is stubbed; selectUnseenReleases is the real one, so a
// lexical comparison in a stub cannot hide a lexical comparison in the code.
vi.mock('../lib/releaseNotes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/releaseNotes')>()),
  loadReleaseNotes: () => [
    { version: '2026.8.11', body: '- tweede' },
    { version: '2026.8.7', body: '- eerste' },
  ],
}));

const route = { path: '/' };
const push = vi.fn();
vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push }),
}));

import ReleaseNotesBanner from './ReleaseNotesBanner.vue';

describe('ReleaseNotesBanner', () => {
  beforeEach(() => {
    putMutate.mockClear();
    push.mockClear();
    route.path = '/';
    settingsData.value = undefined;
  });

  it('shows nothing while settings are loading', () => {
    const wrapper = mount(ReleaseNotesBanner);
    expect(wrapper.find('[data-test="release-notes"]').exists()).toBe(false);
  });

  it('shows nothing for a new user and seeds the newest version', async () => {
    settingsData.value = { last_seen_release: null };
    const wrapper = mount(ReleaseNotesBanner);
    await flushPromises();
    expect(wrapper.find('[data-test="release-notes"]').exists()).toBe(false);
    expect(putMutate).toHaveBeenCalledWith({ last_seen_release: '2026.8.11' });
  });

  it('counts the missed releases in the banner text and stays collapsed', async () => {
    settingsData.value = { last_seen_release: '2026.7.24' };
    const wrapper = mount(ReleaseNotesBanner);
    await flushPromises();
    const banner = wrapper.find('[data-test="release-notes"]');
    expect(banner.attributes('supporting-text')).toBe(
      'Er zijn 2 nieuwe versies sinds je laatste bezoek.',
    );
    expect(wrapper.find('[data-test="release-notes-body"]').exists()).toBe(false);
    expect(putMutate).not.toHaveBeenCalled();
  });

  it('says it in the singular for one release', async () => {
    settingsData.value = { last_seen_release: '2026.8.7' };
    const wrapper = mount(ReleaseNotesBanner);
    await flushPromises();
    expect(wrapper.find('[data-test="release-notes"]').attributes('supporting-text')).toBe(
      'Er is een nieuwe versie sinds je laatste bezoek.',
    );
  });

  it('puts both actions side by side, the dismiss one last', async () => {
    settingsData.value = { last_seen_release: '2026.7.24' };
    const wrapper = mount(ReleaseNotesBanner);
    await flushPromises();
    const actions = wrapper
      .findAll('[slot="actions"]')
      .map((el) => el.attributes('text'));
    expect(actions).toEqual(['Bekijk wat er nieuw is', 'Verberg deze informatie']);
  });

  it('drops the open button and the count once open, and does not fold back', async () => {
    settingsData.value = { last_seen_release: '2026.7.24' };
    const wrapper = mount(ReleaseNotesBanner);
    await flushPromises();
    await wrapper.find('[data-test="release-notes-expand"]').trigger('click');
    expect(wrapper.find('[data-test="release-notes-expand"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="release-notes"]').attributes('supporting-text')).toBeUndefined();
    // Text order, not h3s: in happy-dom DOMPurify drops the tag of the first
    // element. The heading levels are tested on releaseDaysMarkdown.
    const text = wrapper.get('[data-test="release-notes-body"]').text();
    expect(text.indexOf('11 augustus 2026')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('11 augustus 2026')).toBeLessThan(text.indexOf('7 augustus 2026'));
  });

  it('shows only the unseen releases, and links to the page with all of them', async () => {
    settingsData.value = { last_seen_release: '2026.8.7' };
    const wrapper = mount(ReleaseNotesBanner);
    await flushPromises();
    await wrapper.find('[data-test="release-notes-expand"]').trigger('click');
    const body = wrapper.get('[data-test="release-notes-body"]').html();
    expect(body).toContain('tweede');
    expect(body).not.toContain('eerste');
    const all = wrapper.get('[data-test="release-notes-all"]');
    expect(all.attributes('text')).toBe('Lees wat er eerder nieuw was');
    // Dispatch on the element carrying the handler: an nldd-* host does not
    // reliably bubble in happy-dom.
    all.element.dispatchEvent(new Event('click'));
    expect(push).toHaveBeenCalledWith('/nieuw-in-waggle');
  });

  it('stays away from the page that lists every note itself', async () => {
    settingsData.value = { last_seen_release: '2026.7.24' };
    route.path = '/nieuw-in-waggle';
    const wrapper = mount(ReleaseNotesBanner);
    await flushPromises();
    expect(wrapper.find('[data-test="release-notes"]').exists()).toBe(false);
  });

  it('expands on click, newest release first', async () => {
    settingsData.value = { last_seen_release: '2026.7.24' };
    const wrapper = mount(ReleaseNotesBanner);
    await flushPromises();
    await wrapper.find('[data-test="release-notes-expand"]').trigger('click');
    const body = wrapper.find('[data-test="release-notes-body"]');
    expect(body.exists()).toBe(true);
    expect(body.html().indexOf('tweede')).toBeLessThan(body.html().indexOf('eerste'));
  });

  it('writes the newest version away on dismiss', async () => {
    settingsData.value = { last_seen_release: '2026.7.24' };
    const wrapper = mount(ReleaseNotesBanner);
    await flushPromises();
    const button = wrapper.find('[data-test="release-notes-dismiss"]');
    expect(button.attributes('text')).toBe('Verberg deze informatie');
    // Dispatch on the element carrying the handler: an nldd-* host does not
    // reliably bubble in happy-dom.
    button.element.dispatchEvent(new Event('click'));
    expect(putMutate).toHaveBeenCalledWith({ last_seen_release: '2026.8.11' });
  });
});

import { mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// PageShell mounts it. Stubbed rather than fed hooks: it would call
// usePutSettings() too, and the mock below hands those out in call order.
vi.mock('../components/ReleaseNotesBanner.vue', () => ({
  default: { name: 'ReleaseNotesBanner', template: '<div />' },
}));

vi.mock('../components/MmStatusBanner.vue', () => ({
  default: { name: 'MmStatusBanner', template: '<div />' },
}));
vi.mock('../components/SendProblemsBanner.vue', () => ({
  default: { name: 'SendProblemsBanner', template: '<div />' },
}));

vi.mock('../api/hooks', () => ({
  useSettings: vi.fn(),
  usePutSettings: vi.fn(),
}));

// The page only needs its own wiring under test; the other panels pull in the
// whole API layer.
vi.mock('../components/settings/AccountPanel.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../components/settings/AccountDeletePanel.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../components/settings/ExportPanel.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../components/settings/HiddenChannelsPanel.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../components/settings/ImportPanel.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../components/topnav/TopNav.vue', () => ({ default: { template: '<nav />' } }));

import * as hooks from '../api/hooks';
import Settings from './Settings.vue';

const SETTINGS = {
  theme: 'system',
  sync_interval_seconds: 300,
  open_links_in_desktop_app: false,
  hints_seen: [],
  retention_finished_posts_days: 90,
  retention_completed_cards_days: 90,
};

/** One mutation object per usePutSettings() call, handed out in order. */
function mockMutations(count: number) {
  const made = Array.from({ length: count }, () => ({
    mutate: vi.fn(),
    isPending: ref(false),
    isPaused: ref(false),
    isError: ref(false),
  }));
  let i = 0;
  vi.mocked(hooks.usePutSettings).mockImplementation(
    () => made[i++] as unknown as ReturnType<typeof hooks.usePutSettings>,
  );
  return made;
}

describe('Settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hooks.useSettings).mockReturnValue({
      data: computed(() => SETTINGS),
    } as unknown as ReturnType<typeof hooks.useSettings>);
  });

  // The bug this guards: both panels shared one mutation, so saving a theme put
  // "Opslaan..." under Automatisch opruimen too, and a failure would have shown
  // the notice in a panel the user never touched.
  it('keeps each panel on its own save state', async () => {
    const [prefs, retention] = mockMutations(2);
    const wrapper = mount(Settings);

    prefs.isPending.value = true;
    await wrapper.vm.$nextTick();

    expect(wrapper.findComponent({ name: 'PreferencesPanel' }).props('pending')).toBe(true);
    expect(wrapper.findComponent({ name: 'RetentionPanel' }).props('pending')).toBe(false);

    prefs.isPending.value = false;
    prefs.isError.value = true;
    retention.isError.value = false;
    await wrapper.vm.$nextTick();

    expect(wrapper.findComponent({ name: 'PreferencesPanel' }).props('failed')).toBe(true);
    expect(wrapper.findComponent({ name: 'RetentionPanel' }).props('failed')).toBe(false);
  });

  it('resends the last patch of the panel that failed', async () => {
    const [prefs, retention] = mockMutations(2);
    const wrapper = mount(Settings);

    wrapper.findComponent({ name: 'PreferencesPanel' }).props('onChange')({ theme: 'dark' });
    wrapper.findComponent({ name: 'RetentionPanel' }).props('onChange')({
      retention_completed_cards_days: 30,
    });

    wrapper.findComponent({ name: 'PreferencesPanel' }).props('onRetry')();

    expect(prefs.mutate).toHaveBeenLastCalledWith({ theme: 'dark' });
    expect(retention.mutate).toHaveBeenCalledTimes(1); // not resent
  });

  it('does nothing on retry when nothing was saved yet', () => {
    const [prefs] = mockMutations(2);
    const wrapper = mount(Settings);

    wrapper.findComponent({ name: 'PreferencesPanel' }).props('onRetry')();
    expect(prefs.mutate).not.toHaveBeenCalled();
  });

  it('renders the page title as the only h1', () => {
    mockMutations(2);
    const wrapper = mount(Settings);
    const h1 = wrapper.findAll('h1');
    expect(h1.length).toBe(1);
    expect(h1[0].text()).toBe('Instellingen');
  });
});

import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

vi.mock('vue-router', async () => {
  const actual = await vi.importActual<typeof import('vue-router')>('vue-router');
  return {
    ...actual,
    useRouter: () => ({ push: vi.fn() }),
  };
});

vi.mock('../../api/hooks', () => ({
  useLogout: () => ({ mutate: vi.fn() }),
}));

vi.mock('../../stores/searchOverlay', () => ({
  useSearchOverlay: () => ({ open: vi.fn(), isOpen: ref(false) }),
}));

import TopNav from './TopNav.vue';

describe('TopNav hint', () => {
  it('wraps the menu trigger in an active Hint when hintActive', () => {
    const wrapper = mount(TopNav, {
      props: { showSearch: true, hintActive: true },
      global: { stubs: { DevUserSwitcher: true } },
    });
    const hint = wrapper.findComponent({ name: 'Hint' });
    expect(hint.exists()).toBe(true);
    expect(hint.props('active')).toBe(true);
  });
});

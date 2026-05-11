import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { h } from 'vue';

import SortableSection from './SortableSection.vue';

describe('SortableSection', () => {
  function makeRenderItem(_ids: string[]) {
    return (id: string) => h('div', { 'data-testid': `item-${id}` }, id);
  }

  it('toont header met label en count', () => {
    const wrapper = mount(SortableSection, {
      props: {
        sectionId: 'test',
        label: 'Test sectie',
        count: 3,
        open: true,
        onToggle: () => {},
        sortable: false,
        cardIds: ['a', 'b', 'c'],
        renderItem: makeRenderItem(['a', 'b', 'c']),
      },
    });
    expect(wrapper.find('button[aria-expanded]').text()).toContain('Test sectie');
    expect(wrapper.text()).toContain('3');
  });

  it('rendert items als open=true', () => {
    const wrapper = mount(SortableSection, {
      props: {
        sectionId: 'test',
        label: 'X',
        count: 2,
        open: true,
        onToggle: () => {},
        sortable: false,
        cardIds: ['a', 'b'],
        renderItem: makeRenderItem(['a', 'b']),
      },
    });
    expect(wrapper.find('[data-testid="item-a"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="item-b"]').exists()).toBe(true);
  });

  it('rendert geen items als open=false', () => {
    const wrapper = mount(SortableSection, {
      props: {
        sectionId: 'test',
        label: 'X',
        count: 2,
        open: false,
        onToggle: () => {},
        sortable: false,
        cardIds: ['a', 'b'],
        renderItem: makeRenderItem(['a', 'b']),
      },
    });
    expect(wrapper.find('[data-testid="item-a"]').exists()).toBe(false);
  });

  it('toggle-button roept onToggle aan', async () => {
    const onToggle = vi.fn();
    const wrapper = mount(SortableSection, {
      props: {
        sectionId: 'test',
        label: 'X',
        count: 0,
        open: false,
        onToggle,
        sortable: false,
        cardIds: [],
        renderItem: makeRenderItem([]),
      },
    });
    await wrapper.find('button[aria-expanded]').trigger('click');
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('toont empty-state-tekst als count=0 en open=true', () => {
    const wrapper = mount(SortableSection, {
      props: {
        sectionId: 'test',
        label: 'X',
        count: 0,
        open: true,
        onToggle: () => {},
        sortable: false,
        cardIds: [],
        renderItem: makeRenderItem([]),
        emptyText: 'niks hier',
      },
    });
    expect(wrapper.text()).toContain('niks hier');
  });

  it('aria-expanded reflecteert open-state', async () => {
    const wrapper = mount(SortableSection, {
      props: {
        sectionId: 'test',
        label: 'X',
        count: 0,
        open: false,
        onToggle: () => {},
        sortable: false,
        cardIds: [],
        renderItem: makeRenderItem([]),
      },
    });
    expect(wrapper.find('button').attributes('aria-expanded')).toBe('false');
    await wrapper.setProps({ open: true });
    expect(wrapper.find('button').attributes('aria-expanded')).toBe('true');
  });
});

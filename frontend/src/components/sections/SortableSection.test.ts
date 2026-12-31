import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';

import SortableSection from './SortableSection.vue';
import { setShortcutsEnabled } from '../../lib/shortcuts';

function press(target: Element, key: string, altKey = false, code = ''): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { key, altKey, code, bubbles: true, cancelable: true });
  target.dispatchEvent(ev);
  return ev;
}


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

  it('beschrijft de sectie met de Enter-hint zolang er kaarten in staan', () => {
    const props = {
      sectionId: 'test',
      label: 'X',
      count: 1,
      open: true,
      onToggle: () => {},
      sortable: false,
      cardIds: ['a'],
      renderItem: makeRenderItem(['a']),
    };
    const filled = mount(SortableSection, { props });
    expect(filled.find('section').attributes('aria-describedby')).toBe('card-open-hint');
    const empty = mount(SortableSection, { props: { ...props, count: 0, cardIds: [] } });
    expect(empty.find('section').attributes('aria-describedby')).toBeUndefined();
  });

  it('has no heading to fold it with where the page is about this section', () => {
    const wrapper = mount(SortableSection, {
      props: {
        sectionId: 's', label: 'Backlog', count: 1, open: true, hasHeading: false,
        onToggle: vi.fn(), sortable: false, cardIds: ['a'], renderItem: (id: string) => id,
      },
    });
    expect(wrapper.find('button').exists()).toBe(false);
    expect(wrapper.get('section').attributes('aria-label')).toBe('Backlog');
    expect(wrapper.findAll('[data-card-id]')).toHaveLength(1);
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

  describe('hiddenIds', () => {
    function mountHidden(hiddenIds: Set<string>, onReorder = vi.fn()) {
      const renderItem = vi.fn((id: string) => h('div', { 'data-testid': `item-${id}` }, id));
      const wrapper = mount(SortableSection, {
        attachTo: document.body,
        props: {
          sectionId: 'test',
          label: 'X',
          count: 4 - hiddenIds.size,
          open: true,
          onToggle: () => {},
          sortable: true,
          cardIds: ['a', 'b', 'c', 'd'],
          hiddenIds,
          renderItem,
          onReorder,
          emptyText: 'niks gevonden',
        },
      });
      const live = document.createElement('div');
      live.id = 'waggle-live';
      document.body.appendChild(live);
      return { wrapper, renderItem, onReorder, live };
    }

    afterEach(() => {
      vi.useRealTimers();
      document.body.innerHTML = '';
    });

    // The CSS that hides a filtered row is a module class happy-dom does not
    // apply, so read the marker it keys on.
    const shown = (w: ReturnType<typeof mount>) =>
      w.findAll('li[data-sortable-id]:not([data-filtered])').map((li) => li.attributes('data-sortable-id'));

    it('keeps hidden cards mounted and numbers only the visible ones', () => {
      const { wrapper, renderItem } = mountHidden(new Set(['b']));
      expect(wrapper.findAll('li[data-sortable-id]')).toHaveLength(4);
      expect(shown(wrapper)).toEqual(['a', 'c', 'd']);
      const positions = Object.fromEntries(
        renderItem.mock.calls.slice(-4).map(([id, pos, size]) => [id, [pos, size]]),
      );
      expect(positions).toMatchObject({ a: [1, 3], c: [2, 3], d: [3, 3] });
    });

    it('does not remount a row when the search is cleared', async () => {
      const { wrapper } = mountHidden(new Set(['b', 'c']));
      const before = wrapper.find('[data-sortable-id="a"]').element;
      await wrapper.setProps({ hiddenIds: new Set() });
      expect(shown(wrapper)).toEqual(['a', 'b', 'c', 'd']);
      expect(wrapper.find('[data-sortable-id="a"]').element).toBe(before);
    });

    it('shows the empty text when every card is hidden', () => {
      const { wrapper } = mountHidden(new Set(['a', 'b', 'c', 'd']));
      expect(wrapper.text()).toContain('niks gevonden');
      expect(wrapper.find('section').attributes('aria-describedby')).toBeUndefined();
    });

    it('moves past a hidden card and leaves it in its slot', async () => {
      vi.useFakeTimers();
      const { wrapper, onReorder, live } = mountHidden(new Set(['b']));
      press(wrapper.find('[data-sortable-id="a"]').element, 'ArrowDown', true);
      await wrapper.vm.$nextTick();

      expect(wrapper.findAll('li[data-sortable-id]').map((li) => li.attributes('data-sortable-id')))
        .toEqual(['c', 'b', 'a', 'd']);
      vi.advanceTimersByTime(500);
      expect(live.textContent).toBe('Verplaatst naar positie 2 van 3');
      expect(onReorder).toHaveBeenCalledWith({ activeId: 'a', overId: 'c', dropPosition: 'after' });
    });
  });

  describe('Alt-move', () => {
    function mountThree(onReorder = vi.fn()) {
      const wrapper = mount(SortableSection, {
        attachTo: document.body,
        props: {
          sectionId: 'test',
          label: 'X',
          count: 3,
          open: true,
          onToggle: () => {},
          sortable: true,
          cardIds: ['a', 'b', 'c'],
          renderItem: makeRenderItem(['a', 'b', 'c']),
          onReorder,
        },
      });
      // App.vue normally provides this; replicate it for announce() to have
      // somewhere to write.
      const live = document.createElement('div');
      live.id = 'waggle-live';
      document.body.appendChild(live);
      return { wrapper, onReorder, live };
    }

    afterEach(() => {
      document.getElementById('waggle-live')?.remove();
      document.body.innerHTML = '';
      setShortcutsEnabled(true);
    });

    it('Alt+ArrowDown moves the focused card down and announces it', async () => {
      const { wrapper, live } = mountThree();
      const ev = press(wrapper.find('[data-sortable-id="a"]').element, 'ArrowDown', true);
      await wrapper.vm.$nextTick();
      await new Promise((r) => requestAnimationFrame(r));

      expect(ev.defaultPrevented).toBe(true);
      expect(wrapper.findAll('li').map((li) => li.attributes('data-sortable-id'))).toEqual(['b', 'a', 'c']);
      expect(live.textContent).toBe('Verplaatst naar positie 2 van 3');
    });

    it('keeps focus on the same card after Alt+ArrowUp', async () => {
      const { wrapper } = mountThree();
      const cardB = wrapper.find('[data-sortable-id="b"]').element as HTMLElement;
      cardB.focus();
      expect(document.activeElement).toBe(cardB);

      press(cardB, 'ArrowUp', true);
      await wrapper.vm.$nextTick();
      await wrapper.vm.$nextTick();

      expect(wrapper.findAll('li').map((li) => li.attributes('data-sortable-id'))).toEqual(['b', 'a', 'c']);
      expect(document.activeElement).toBe(wrapper.find('[data-sortable-id="b"]').element);
    });

    it('keeps focus on the same card after Alt+ArrowDown', async () => {
      const { wrapper } = mountThree();
      const cardA = wrapper.find('[data-sortable-id="a"]').element as HTMLElement;
      cardA.focus();
      expect(document.activeElement).toBe(cardA);

      press(cardA, 'ArrowDown', true);
      await wrapper.vm.$nextTick();
      await wrapper.vm.$nextTick();

      expect(wrapper.findAll('li').map((li) => li.attributes('data-sortable-id'))).toEqual(['b', 'a', 'c']);
      expect(document.activeElement).toBe(wrapper.find('[data-sortable-id="a"]').element);
    });

    // happy-dom lays nothing out - every rect is zero - so each of these
    // stands in a rect for the case it is about. The move measures in a frame
    // queued after nextTick; ours is queued after it, so it runs second. A fixed
    // timeout raced that frame on a loaded runner.
    function stubRect(el: HTMLElement, top: number, height: number) {
      el.getBoundingClientRect = () =>
        ({ top, bottom: top + height, height }) as DOMRect;
    }

    const afterMove = async () => {
      await nextTick();
      await new Promise((resolve) => requestAnimationFrame(resolve));
    };

    it('scrolls a card hanging off the bottom back into view after an Alt-move', async () => {
      const { wrapper } = mountThree();
      const cardA = wrapper.find('[data-sortable-id="a"]').element as HTMLElement;
      const scrollSpy = vi.fn();
      cardA.scrollIntoView = scrollSpy;
      stubRect(cardA, window.innerHeight - 40, 200);
      cardA.focus();

      press(cardA, 'ArrowDown', true);
      await afterMove();

      expect(scrollSpy).toHaveBeenCalledWith({ block: 'end' });
    });

    it('scrolls a card pushed above the fold back into view after an Alt-move', async () => {
      const { wrapper } = mountThree();
      const cardB = wrapper.find('[data-sortable-id="b"]').element as HTMLElement;
      const scrollSpy = vi.fn();
      cardB.scrollIntoView = scrollSpy;
      stubRect(cardB, -50, 200);
      cardB.focus();

      press(cardB, 'ArrowUp', true);
      await afterMove();

      expect(scrollSpy).toHaveBeenCalledWith({ block: 'start' });
    });

    it('leaves a card that is already fully in view where it is', async () => {
      const { wrapper } = mountThree();
      const cardB = wrapper.find('[data-sortable-id="b"]').element as HTMLElement;
      const scrollSpy = vi.fn();
      cardB.scrollIntoView = scrollSpy;
      stubRect(cardB, 100, 200);
      cardB.focus();

      press(cardB, 'ArrowUp', true);
      await afterMove();

      expect(scrollSpy).not.toHaveBeenCalled();
    });

    it('restores focus with preventScroll so the focus call cannot also scroll the page', async () => {
      const { wrapper } = mountThree();
      const cardB = wrapper.find('[data-sortable-id="b"]').element as HTMLElement;
      cardB.focus();
      const focusSpy = vi.spyOn(cardB, 'focus');

      press(cardB, 'ArrowUp', true);
      await wrapper.vm.$nextTick();
      await wrapper.vm.$nextTick();

      expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    });

    // Alt+arrow is not a character-key shortcut, so it has no letter alias to
    // gate and keeps working when shortcuts_enabled is off - same exemption
    // the plain arrows already had (WCAG 2.1.4).
    it('Alt+ArrowDown keeps moving the card while shortcuts are disabled', async () => {
      const { wrapper } = mountThree();
      setShortcutsEnabled(false);
      const ev = press(wrapper.find('[data-sortable-id="a"]').element, 'ArrowDown', true);
      await wrapper.vm.$nextTick();
      expect(ev.defaultPrevented).toBe(true);
      expect(wrapper.findAll('li').map((li) => li.attributes('data-sortable-id'))).toEqual(['b', 'a', 'c']);
    });

    // Windows/Linux: Alt+j reports event.key === 'j' unmangled.
    it('Alt+J moves the focused card down (Windows/Linux key signal)', async () => {
      const { wrapper } = mountThree();
      const ev = press(wrapper.find('[data-sortable-id="a"]').element, 'j', true, 'KeyJ');
      await wrapper.vm.$nextTick();

      expect(ev.defaultPrevented).toBe(true);
      expect(wrapper.findAll('li').map((li) => li.attributes('data-sortable-id'))).toEqual(['b', 'a', 'c']);
    });

    it('Alt+K moves the focused card up (Windows/Linux key signal)', async () => {
      const { wrapper } = mountThree();
      const cardB = wrapper.find('[data-sortable-id="b"]').element as HTMLElement;
      const ev = press(cardB, 'k', true, 'KeyK');
      await wrapper.vm.$nextTick();

      expect(ev.defaultPrevented).toBe(true);
      expect(wrapper.findAll('li').map((li) => li.attributes('data-sortable-id'))).toEqual(['b', 'a', 'c']);
    });

    // macOS: Option composes a character, so event.key is mangled ('∆'/'˚')
    // and only event.code still reports the physical key.
    it('Alt+J moves the focused card down (macOS mangled-key signal)', async () => {
      const { wrapper } = mountThree();
      const ev = press(wrapper.find('[data-sortable-id="a"]').element, '∆', true, 'KeyJ');
      await wrapper.vm.$nextTick();

      expect(ev.defaultPrevented).toBe(true);
      expect(wrapper.findAll('li').map((li) => li.attributes('data-sortable-id'))).toEqual(['b', 'a', 'c']);
    });

    it('Alt+K moves the focused card up (macOS mangled-key signal)', async () => {
      const { wrapper } = mountThree();
      const cardB = wrapper.find('[data-sortable-id="b"]').element as HTMLElement;
      const ev = press(cardB, '˚', true, 'KeyK');
      await wrapper.vm.$nextTick();

      expect(ev.defaultPrevented).toBe(true);
      expect(wrapper.findAll('li').map((li) => li.attributes('data-sortable-id'))).toEqual(['b', 'a', 'c']);
    });

    // Alt+letter IS a character-key shortcut (unlike Alt+arrow), so it must
    // respect the WCAG 2.1.4 kill switch.
    it('Alt+J does nothing while shortcuts are disabled', async () => {
      const { wrapper } = mountThree();
      setShortcutsEnabled(false);
      const ev = press(wrapper.find('[data-sortable-id="a"]').element, 'j', true, 'KeyJ');
      await wrapper.vm.$nextTick();

      expect(ev.defaultPrevented).toBe(false);
      expect(wrapper.findAll('li').map((li) => li.attributes('data-sortable-id'))).toEqual(['a', 'b', 'c']);
    });

    it('a bare Space is left to the browser', async () => {
      const { wrapper } = mountThree();
      const ev = press(wrapper.find('[data-sortable-id="a"]').element, ' ');
      await wrapper.vm.$nextTick();

      expect(ev.defaultPrevented).toBe(false);
      expect(wrapper.findAll('li').map((li) => li.attributes('data-sortable-id'))).toEqual(['a', 'b', 'c']);
    });

    it('a move in a non-sortable section does nothing', async () => {
      const onReorder = vi.fn();
      const wrapper = mount(SortableSection, {
        attachTo: document.body,
        props: {
          sectionId: 'test',
          label: 'X',
          count: 3,
          open: true,
          onToggle: () => {},
          sortable: false,
          cardIds: ['a', 'b', 'c'],
          renderItem: makeRenderItem(['a', 'b', 'c']),
          onReorder,
        },
      });
      const ev = press(wrapper.find('[data-sortable-id="a"]').element, 'ArrowDown', true);
      await wrapper.vm.$nextTick();

      expect(ev.defaultPrevented).toBe(false);
      expect(wrapper.findAll('li').map((li) => li.attributes('data-sortable-id'))).toEqual(['a', 'b', 'c']);
      expect(onReorder).not.toHaveBeenCalled();
    });

    it('persists the final position once after a burst of moves', async () => {
      vi.useFakeTimers();
      const onReorder = vi.fn();
      const { wrapper } = mountThree(onReorder);

      // a: 0 -> 1 -> 2 (ends up last, behind c).
      press(wrapper.find('[data-sortable-id="a"]').element, 'ArrowDown', true);
      await wrapper.vm.$nextTick();
      press(wrapper.find('[data-sortable-id="a"]').element, 'ArrowDown', true);
      await wrapper.vm.$nextTick();

      expect(onReorder).not.toHaveBeenCalled();
      vi.advanceTimersByTime(500);

      expect(onReorder).toHaveBeenCalledTimes(1);
      expect(onReorder).toHaveBeenCalledWith({ activeId: 'a', overId: 'c', dropPosition: 'after' });
      vi.useRealTimers();
    });

    it('flushes the first card\'s pending move when a different card moves within the debounce window', async () => {
      vi.useFakeTimers();
      const onReorder = vi.fn();
      const { wrapper } = mountThree(onReorder);

      // a: 0 -> 1, order becomes [b, a, c].
      press(wrapper.find('[data-sortable-id="a"]').element, 'ArrowDown', true);
      await wrapper.vm.$nextTick();
      expect(onReorder).not.toHaveBeenCalled();

      // c: 2 -> 1 within the debounce window, order becomes [b, c, a].
      press(wrapper.find('[data-sortable-id="c"]').element, 'ArrowUp', true);
      await wrapper.vm.$nextTick();

      // a's move must be flushed immediately, not overwritten.
      expect(onReorder).toHaveBeenCalledTimes(1);
      expect(onReorder).toHaveBeenCalledWith({ activeId: 'a', overId: 'c', dropPosition: 'after' });

      vi.advanceTimersByTime(500);

      // c's move persists too - two cards, two commits.
      expect(onReorder).toHaveBeenCalledTimes(2);
      expect(onReorder).toHaveBeenNthCalledWith(2, { activeId: 'c', overId: 'b', dropPosition: 'after' });
      vi.useRealTimers();
    });

    it('keeps an uncommitted move when a refetch with the old order lands mid-burst', async () => {
      vi.useFakeTimers();
      const onReorder = vi.fn();
      const { wrapper } = mountThree(onReorder);
      const ids = () => wrapper.findAll('li').map((li) => li.attributes('data-sortable-id'));

      press(wrapper.find('[data-sortable-id="a"]').element, 'ArrowDown', true);
      await wrapper.vm.$nextTick();
      await wrapper.setProps({ cardIds: ['a', 'b', 'c'] });
      expect(ids()).toEqual(['b', 'a', 'c']);

      vi.advanceTimersByTime(500);
      expect(onReorder).toHaveBeenCalledWith({ activeId: 'a', overId: 'b', dropPosition: 'after' });

      await wrapper.setProps({ cardIds: ['c', 'b', 'a'] });
      expect(ids()).toEqual(['c', 'b', 'a']);
      vi.useRealTimers();
    });

    it('flushes a pending move on unmount instead of losing it', async () => {
      const onReorder = vi.fn();
      const { wrapper } = mountThree(onReorder);
      press(wrapper.find('[data-sortable-id="a"]').element, 'ArrowDown', true);
      await wrapper.vm.$nextTick();

      expect(onReorder).not.toHaveBeenCalled();
      wrapper.unmount();
      expect(onReorder).toHaveBeenCalledTimes(1);
      expect(onReorder).toHaveBeenCalledWith({ activeId: 'a', overId: 'b', dropPosition: 'after' });
    });
  });
});

import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';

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
    // stands in a rect for the case it is about. The move measures a frame
    // after the DOM settles, hence the extra wait.
    function stubRect(el: HTMLElement, top: number, height: number) {
      el.getBoundingClientRect = () =>
        ({ top, bottom: top + height, height }) as DOMRect;
    }

    const afterMove = () => new Promise((resolve) => setTimeout(resolve, 20));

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

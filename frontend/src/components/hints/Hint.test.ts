import { mount } from '@vue/test-utils';
import { afterEach, describe, it, expect, vi } from 'vitest';

import Hint from './Hint.vue';

describe('Hint', () => {
  it('renders the slotted control and passes text to the NLDD element', () => {
    const wrapper = mount(Hint, {
      props: { active: true, text: 'Titel', supportingText: 'Uitleg' },
      slots: { default: '<button id="anchor">Knop</button>' },
    });
    const host = wrapper.find('nldd-just-in-time-education');
    expect(host.exists()).toBe(true);
    expect(host.attributes('text')).toBe('Titel');
    expect(wrapper.find('#anchor').exists()).toBe(true);
  });

  /** NLDD's own close: on the coach-mark itself, not bubbling. */
  const nlddClose = (reason: string) => new CustomEvent('close', { detail: { reason } });

  it('emits close with the reason from NLDD', async () => {
    const wrapper = mount(Hint, {
      props: { active: true, text: 'Titel' },
      slots: { default: '<button>Knop</button>' },
    });
    const host = wrapper.find('nldd-just-in-time-education').element;
    host.dispatchEvent(nlddClose('dismissed'));
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('close')?.[0]).toEqual(['dismissed']);
  });

  // A card list mounts one hint per row, all inactive but for the tour's current
  // one. They fire close too, and a tour that counted those raced through its
  // steps on a single click - opening a card and dismissing itself on the way.
  it('stays quiet when it is not the active coach-mark', async () => {
    const wrapper = mount(Hint, {
      props: { active: false, text: 'Titel' },
      slots: { default: '<button>Knop</button>' },
    });
    const host = wrapper.find('nldd-just-in-time-education').element;
    host.dispatchEvent(nlddClose('dismissed'));
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  // The inbox tour nests coach-marks (section > row > card actions): closing the
  // inner one must not close the step around it.
  it('leaves the close of a nested coach-mark to that coach-mark', async () => {
    const outer = vi.fn();
    const inner = vi.fn();
    const wrapper = mount({
      components: { Hint },
      setup: () => ({ outer, inner }),
      template: `<Hint :active="true" text="Buitenste" @close="outer">
        <Hint :active="true" text="Binnenste" @close="inner"><button>Knop</button></Hint>
      </Hint>`,
    });
    wrapper.findAll('nldd-just-in-time-education')[1].element.dispatchEvent(nlddClose('dismissed'));
    await wrapper.vm.$nextTick();
    expect(inner).toHaveBeenCalledWith('dismissed');
    expect(outer).not.toHaveBeenCalled();
  });

  it('ignores a close that bubbles up from the control it wraps', async () => {
    const wrapper = mount(Hint, {
      props: { active: true, text: 'Titel' },
      slots: { default: '<button id="ctrl">Knop</button>' },
    });
    wrapper.find('#ctrl').element.dispatchEvent(
      new CustomEvent('close', { detail: { reason: 'dismissed' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  // The callout renders in the top layer but stays a DOM descendant of the control
  // it points at, so its dismiss-click would otherwise also activate that control
  // (dismissing the card-actions hint would open the card).
  it('keeps a callout click from reaching the anchored control, but not a slot click', () => {
    const wrapper = mount(
      {
        components: { Hint },
        template: `<div>
          <Hint :active="true" text="Titel"><button id="ctrl">Knop</button></Hint>
        </div>`,
      },
      { attachTo: document.body },
    );

    // Read the event's own propagation flag rather than a listener above the
    // host: an event does not reliably bubble through an nldd-* element in
    // happy-dom.
    const calloutClick = new MouseEvent('click', { bubbles: true });
    wrapper.find('nldd-just-in-time-education').element.dispatchEvent(calloutClick);
    expect(calloutClick.cancelBubble).toBe(true);

    const slotClick = new MouseEvent('click', { bubbles: true });
    wrapper.find('#ctrl').element.dispatchEvent(slotClick);
    expect(slotClick.cancelBubble).toBe(false);

    wrapper.unmount();
  });

  // NLDD closes the callout on a click or key press beside it and the tours put the
  // step straight back. Re-opening lifts it above whatever that click opened and
  // pulls focus into it, so typing in a composer went nowhere.
  describe('a step put back after a click beside it', () => {
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

    afterEach(() => {
      document.body.innerHTML = '';
    });

    async function ignoredAndPutBack() {
      const wrapper = mount(Hint, {
        props: { active: true, text: 'Titel' },
        slots: { default: '<button>Knop</button>' },
        attachTo: document.body,
      });
      const host = () => wrapper.find('nldd-just-in-time-education');
      host().element.dispatchEvent(nlddClose('ignored'));
      await wrapper.setProps({ active: false });
      await wrapper.setProps({ active: true });
      return { wrapper, host };
    }

    it('waits while a text field elsewhere has focus', async () => {
      const field = document.createElement('textarea');
      document.body.append(field);
      field.focus();

      const { wrapper, host } = await ignoredAndPutBack();
      await tick();
      expect(host().attributes('active')).toBe('false');

      field.blur();
      await tick();
      await wrapper.vm.$nextTick();
      expect(host().attributes('active')).toBe('true');
      wrapper.unmount();
    });

    it('waits while an overlay is open', async () => {
      const overlay = document.createElement('div');
      overlay.setAttribute('aria-modal', 'true');
      document.body.append(overlay);

      const { wrapper, host } = await ignoredAndPutBack();
      await tick();
      expect(host().attributes('active')).toBe('false');

      overlay.remove();
      document.dispatchEvent(new Event('pointerup'));
      await tick();
      await wrapper.vm.$nextTick();
      expect(host().attributes('active')).toBe('true');
      wrapper.unmount();
    });

    it('comes straight back when nothing else is going on', async () => {
      const { wrapper, host } = await ignoredAndPutBack();
      await tick();
      await wrapper.vm.$nextTick();
      expect(host().attributes('active')).toBe('true');
      wrapper.unmount();
    });

    it('does not hold back a step the user moved on to', async () => {
      const field = document.createElement('textarea');
      document.body.append(field);
      field.focus();

      const wrapper = mount(Hint, {
        props: { active: true, text: 'Titel' },
        slots: { default: '<button>Knop</button>' },
        attachTo: document.body,
      });
      const host = wrapper.find('nldd-just-in-time-education');
      host.element.dispatchEvent(nlddClose('dismissed'));
      await wrapper.setProps({ active: false });
      await wrapper.setProps({ active: true });
      expect(host.attributes('active')).toBe('true');
      wrapper.unmount();
    });
  });
});

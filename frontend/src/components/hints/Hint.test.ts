import { mount } from '@vue/test-utils';
import { describe, it, expect, vi } from 'vitest';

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

  it('emits close with the reason from nldd-close', async () => {
    const wrapper = mount(Hint, {
      props: { active: true, text: 'Titel' },
      slots: { default: '<button>Knop</button>' },
    });
    const host = wrapper.find('nldd-just-in-time-education').element;
    host.dispatchEvent(
      new CustomEvent('nldd-close', { detail: { reason: 'dismissed' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('close')?.[0]).toEqual(['dismissed']);
  });

  // A card list mounts one hint per row, all inactive but for the tour's current
  // one. They fire nldd-close too, and a tour that counted those raced through
  // its steps on a single click - opening a card and dismissing itself on the way.
  it('stays quiet when it is not the active coach-mark', async () => {
    const wrapper = mount(Hint, {
      props: { active: false, text: 'Titel' },
      slots: { default: '<button>Knop</button>' },
    });
    const host = wrapper.find('nldd-just-in-time-education').element;
    host.dispatchEvent(
      new CustomEvent('nldd-close', { detail: { reason: 'dismissed' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  // The inbox tour nests coach-marks (section > row > card actions) and nldd-close
  // bubbles, so an ancestor must not treat a descendant's close as its own.
  it('ignores a bubbled nldd-close from a nested coach-mark', async () => {
    const wrapper = mount(Hint, {
      props: { active: true, text: 'Buitenste' },
      slots: {
        default: '<div><nldd-just-in-time-education id="inner" /></div>',
      },
    });
    const inner = wrapper.find('#inner').element;
    inner.dispatchEvent(
      new CustomEvent('nldd-close', { detail: { reason: 'dismissed' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  // The callout renders in the top layer but stays a DOM descendant of the control
  // it points at, so its dismiss-click would otherwise also activate that control
  // (dismissing the card-actions hint would open the card).
  it('keeps a callout click from reaching the anchored control, but not a slot click', () => {
    const onParent = vi.fn();
    const wrapper = mount(
      {
        components: { Hint },
        setup: () => ({ onParent }),
        template: `<div @click="onParent">
          <Hint :active="true" text="Titel"><button id="ctrl">Knop</button></Hint>
        </div>`,
      },
      { attachTo: document.body },
    );

    // A click inside the callout retargets to the host element.
    wrapper
      .find('nldd-just-in-time-education')
      .element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onParent).not.toHaveBeenCalled();

    // A click on the slotted control must still reach its owner.
    wrapper.find('#ctrl').element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onParent).toHaveBeenCalledTimes(1);

    wrapper.unmount();
  });
});

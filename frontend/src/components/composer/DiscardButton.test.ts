import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import DiscardButton from './DiscardButton.vue';

describe('DiscardButton', () => {
  it('renders a labelled button with the trash icon', () => {
    const w = mount(DiscardButton, { props: { labelled: true } });

    const btn = w.find('nldd-button');
    expect(btn.exists()).toBe(true);
    expect(btn.attributes('start-icon')).toBe('trash');
    expect(btn.attributes('text')).toBe('Weggooien');
    expect(btn.attributes('appearance')).toBe('critical-transparent');
  });

  it('renders an icon-button by default, still named for screen readers', () => {
    const w = mount(DiscardButton);

    const btn = w.find('nldd-icon-button');
    expect(btn.exists()).toBe(true);
    expect(w.find('nldd-button').exists()).toBe(false);
    expect(btn.attributes('icon')).toBe('trash');
    // `text` is what NLDD turns into the aria-label and the tooltip.
    expect(btn.attributes('text')).toBe('Weggooien');
  });

  it('emits discard on click', async () => {
    const w = mount(DiscardButton);

    await w.find('nldd-icon-button').trigger('click');

    expect(w.emitted('discard')).toHaveLength(1);
  });

  it('takes a context-specific accessible name', () => {
    const w = mount(DiscardButton, { props: { label: 'Concept weggooien: Naar #algemeen' } });

    expect(w.find('nldd-icon-button').attributes('text')).toBe(
      'Concept weggooien: Naar #algemeen',
    );
  });

  it('omits the disabled attribute unless disabled', () => {
    expect(mount(DiscardButton).find('nldd-icon-button').attributes('disabled')).toBeUndefined();
    expect(
      mount(DiscardButton, { props: { disabled: true } })
        .find('nldd-icon-button')
        .attributes('disabled'),
    ).toBeDefined();
  });
});

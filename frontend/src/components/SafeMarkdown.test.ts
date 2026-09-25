import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import type { ResolvedMention } from '../lib/mentions';
import { refElement } from '../lib/refElement';
import SafeMarkdown from './SafeMarkdown.vue';

const alice: ResolvedMention = {
  username: 'alice',
  userId: 'u-alice',
  displayName: 'Alice A',
  position: '',
  avatarVersion: 0,
  url: null,
};

describe('SafeMarkdown', () => {
  it('renders the markdown into its own element, with the classes it is given', () => {
    const wrapper = mount(SafeMarkdown, {
      props: { source: '**vet** en _schuin_' },
      attrs: { class: 'wg-prose' },
    });

    expect(wrapper.element.tagName).toBe('DIV');
    expect(wrapper.classes()).toContain('wg-prose');
    expect(wrapper.html()).toContain('<strong>vet</strong>');
    expect(wrapper.html()).toContain('<em>schuin</em>');
  });

  it('draws a resolved mention as a button, or as text when it may not be one', () => {
    const asButton = mount(SafeMarkdown, { props: { source: 'cc @alice', mentions: { alice } } });
    expect(asButton.find('button.mm-mention').text()).toBe('@Alice A');

    const asText = mount(SafeMarkdown, {
      props: { source: 'cc @alice', mentions: { alice }, interactiveMentions: false },
    });
    expect(asText.find('button').exists()).toBe(false);
    expect(asText.find('span.mm-mention.mm-name').text()).toBe('@Alice A');
  });

  it('leaves @-tokens alone without a mention map', () => {
    const wrapper = mount(SafeMarkdown, { props: { source: 'cc @alice' } });

    expect(wrapper.find('.mm-mention').exists()).toBe(false);
    expect(wrapper.text()).toBe('cc @alice');
  });
});

describe('refElement', () => {
  it('takes an element as is, and the root element of a component instance', () => {
    const div = document.createElement('div');
    expect(refElement(div)).toBe(div);

    const wrapper = mount(SafeMarkdown, { props: { source: 'x' } });
    expect(refElement(wrapper.vm)).toBe(wrapper.element);
  });

  it('is null for an unmounted ref', () => {
    expect(refElement(null)).toBeNull();
  });
});

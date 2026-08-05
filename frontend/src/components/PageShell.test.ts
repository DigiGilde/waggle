import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';

import PageShell from './PageShell.vue';

function mountShell() {
  return mount(PageShell, {
    slots: {
      nav: '<nav class="nav-stub"><a href="/x">Menu</a></nav>',
      default: '<p class="content">Inhoud</p>',
    },
    attachTo: document.body,
  });
}

describe('PageShell', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('wraps the nav in a skip link', () => {
    const w = mountShell();
    const skip = w.get('nldd-skip-link');
    expect(skip.attributes('text')).toBe('Direct naar de inhoud');
    expect(skip.find('.nav-stub').exists()).toBe(true);
  });

  it('renders the page content in a main landmark', () => {
    const w = mountShell();
    expect(w.get('main').find('.content').exists()).toBe(true);
  });

  // Load-bearing: without href, nldd-skip-link focuses its own
  // nextElementSibling. Anything between the wrapper and <main> would take
  // the focus instead and the skip link would stop bypassing the nav.
  it('keeps main as the next sibling of the skip link', () => {
    const w = mountShell();
    const skip = w.get('nldd-skip-link').element;
    expect(skip.nextElementSibling?.tagName).toBe('MAIN');
  });
});

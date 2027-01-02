import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';

vi.mock('../components/cards/CardPage.vue', () => ({
  default: { name: 'CardPage', props: ['cardId', 'parent', 'openAtNotes'], template: '<div />' },
}));

import Bericht from './Bericht.vue';

describe('Bericht', () => {
  it('shows the message in the address, with the page it is below as the way back', async () => {
    const component = { template: '<i />' };
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/notities', name: 'notes', component, meta: { title: 'Notities' } },
        { path: '/notities/:cardId', name: 'notes-message', component, meta: { title: 'Bericht - Notities', parent: 'notes' } },
        { path: '/zoeken', name: 'search', component, meta: { title: 'Zoeken' } },
        { path: '/zoeken/:cardId', name: 'search-message', component, meta: { title: 'Bericht - Zoeken', parent: 'search' } },
      ],
    });
    await router.push('/notities/c1');
    const wrapper = mount(Bericht, { global: { plugins: [router] } });
    const page = wrapper.getComponent({ name: 'CardPage' });
    expect(page.props()).toMatchObject({
      cardId: 'c1', parent: { text: 'Notities', to: { path: '/notities' } }, openAtNotes: false,
    });

    // Another message is another page, which starts at its top.
    await router.push('/notities/c2');
    const other = wrapper.getComponent({ name: 'CardPage' });
    expect(other.props('cardId')).toBe('c2');
    expect(other.element).not.toBe(page.element);

    // The search leads here by a note only.
    await router.push('/zoeken/c2');
    expect(wrapper.getComponent({ name: 'CardPage' }).props())
      .toMatchObject({ parent: { text: 'Zoeken', to: { path: '/zoeken' } }, openAtNotes: true });
  });
});

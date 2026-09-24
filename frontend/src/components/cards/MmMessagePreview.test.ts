import { ref } from 'vue';
import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { useResolvedMentions } = vi.hoisted(() => ({ useResolvedMentions: vi.fn() }));
vi.mock('../../api/mentions', () => ({ useResolvedMentions }));

import { _resetMentionCache } from '../../lib/mentionCache';
import MmMessagePreview from './MmMessagePreview.vue';

beforeEach(() => {
  _resetMentionCache();
  useResolvedMentions.mockReset();
  useResolvedMentions.mockReturnValue({
    data: ref({
      alice: {
        user_id: 'u-alice',
        username: 'alice',
        display_name: 'Alice de Vries',
        avatar_version: 0,
        position: '',
      },
    }),
  });
});

describe('MmMessagePreview', () => {
  // The preview sits in a row that is itself the button that opens the card.
  it('shows a resolved mention by name, as text rather than a nested button', () => {
    const wrapper = mount(MmMessagePreview, {
      props: { message: 'vraag aan @alice', accountId: 'a1', channelId: 'c1' },
    });

    const [accountId, channelId, names] = useResolvedMentions.mock.calls[0]!;
    expect([accountId, channelId, names.value]).toEqual(['a1', 'c1', ['alice']]);
    expect(wrapper.find('span.mm-mention.mm-name').text()).toBe('@Alice de Vries');
    expect(wrapper.find('button').exists()).toBe(false);
  });

  it('only resolves the names inside the rendered slice', () => {
    mount(MmMessagePreview, {
      props: { message: `${'x'.repeat(500)} @bob`, accountId: 'a1', channelId: 'c1' },
    });

    expect(useResolvedMentions.mock.calls[0]![2].value).toEqual([]);
  });
});

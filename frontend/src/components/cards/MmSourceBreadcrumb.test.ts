import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import type { MattermostSourceData } from '../../types/api';
import MmSourceBreadcrumb from './MmSourceBreadcrumb.vue';

// Minimal MattermostSourceData stub.
function mkSd(overrides: Partial<MattermostSourceData> = {}): MattermostSourceData {
  return {
    post_id: 'p1',
    channel_id: 'c1',
    channel_name: 'general',
    team_name: 'myteam',
    permalink: 'https://mm.example.com/myteam/pl/post123',
    author_id: 'u1',
    author_username: 'alice',
    author_display_name: 'Alice',
    message: 'hello',
    posted_at: '2026-01-01T00:00:00Z',
    thread_root_id: null,
    ...overrides,
  };
}

describe('MmSourceBreadcrumb', () => {
  it('renders @username without anchors for DM channels', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: { sd: mkSd({ channel_type: 'D', author_username: 'bob' }), scheme: 'mattermost' },
    });
    expect(wrapper.text()).toContain('@bob');
    expect(wrapper.findAll('a')).toHaveLength(0);
  });

  it('renders team and channel links with mattermost:// hrefs when scheme is mattermost', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: { sd: mkSd(), scheme: 'mattermost' },
    });
    const links = wrapper.findAll('a');
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const link of links) {
      expect(link.attributes('href')).toMatch(/^mattermost:\/\//);
    }
  });

  it('renders team and channel links with https:// hrefs when scheme is https', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: { sd: mkSd(), scheme: 'https' },
    });
    const links = wrapper.findAll('a');
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const link of links) {
      expect(link.attributes('href')).toMatch(/^https:\/\//);
    }
  });

  it('renders thread crumb when thread_root_id is set', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: { sd: mkSd({ thread_root_id: 'root-post-1' }), scheme: 'mattermost' },
    });
    expect(wrapper.text()).toContain('thread');
  });

  it('does not render thread crumb when thread_root_id is null', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: { sd: mkSd({ thread_root_id: null }), scheme: 'mattermost' },
    });
    expect(wrapper.text()).not.toContain('thread');
  });

  it('shows channel_display_name when available (no # prefix)', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: {
        sd: mkSd({ channel_display_name: 'General Channel', channel_name: 'general' }),
        scheme: 'mattermost',
      },
    });
    expect(wrapper.text()).toContain('General Channel');
    expect(wrapper.text()).not.toContain('#general');
  });

  it('falls back to #channel_name when channel_display_name is missing', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: {
        sd: mkSd({ channel_display_name: undefined, channel_name: 'general' }),
        scheme: 'mattermost',
      },
    });
    expect(wrapper.text()).toContain('#general');
  });

  it('falls back to #channel_name when channel_display_name is empty string', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: {
        sd: mkSd({ channel_display_name: '', channel_name: 'general' }),
        scheme: 'mattermost',
      },
    });
    expect(wrapper.text()).toContain('#general');
  });
});

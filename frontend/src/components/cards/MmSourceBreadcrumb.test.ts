import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import type { CardContent, MattermostSourceData } from '../../types/api';
import MmSourceBreadcrumb from './MmSourceBreadcrumb.vue';

// The refs the card stores.
function mkSd(overrides: Partial<MattermostSourceData> = {}): MattermostSourceData {
  return {
    post_id: 'p1',
    channel_id: 'c1',
    channel_name: 'general',
    permalink: 'https://mm.example.com/myteam/pl/post123',
    thread_root_id: null,
    ...overrides,
  };
}

// The labels the content query supplies.
function mkContent(overrides: Partial<CardContent> = {}): CardContent {
  return {
    post_id: 'p1',
    message: 'hello',
    author_id: 'u1',
    author_username: 'alice',
    author_display_name: 'Alice',
    author_avatar_version: 0,
    channel_display_name: '',
    channel_type: 'O',
    team_name: 'myteam',
    posted_at: '2026-01-01T00:00:00Z',
    reply_count: 0,
    attachments: [],
    ...overrides,
  };
}

describe('MmSourceBreadcrumb', () => {
  it('renders @username without anchors for DM channels', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: {
        sd: mkSd(),
        content: mkContent({ channel_type: 'D', author_username: 'bob' }),
        scheme: 'mattermost',
      },
    });
    expect(wrapper.text()).toContain('@bob');
    expect(wrapper.findAll('a')).toHaveLength(0);
  });

  it('renders team and channel links with mattermost:// hrefs when scheme is mattermost', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: { sd: mkSd(), content: mkContent(), scheme: 'mattermost' },
    });
    const links = wrapper.findAll('a');
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const link of links) {
      expect(link.attributes('href')).toMatch(/^mattermost:\/\//);
    }
  });

  it('renders team and channel links with https:// hrefs when scheme is https', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: { sd: mkSd(), content: mkContent(), scheme: 'https' },
    });
    const links = wrapper.findAll('a');
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const link of links) {
      expect(link.attributes('href')).toMatch(/^https:\/\//);
    }
  });

  it('renders thread crumb when thread_root_id is set', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: {
        sd: mkSd({ thread_root_id: 'root-post-1' }),
        content: mkContent(),
        scheme: 'mattermost',
      },
    });
    expect(wrapper.text()).toContain('thread');
  });

  it('does not render thread crumb when thread_root_id is null', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: { sd: mkSd({ thread_root_id: null }), content: mkContent(), scheme: 'mattermost' },
    });
    expect(wrapper.text()).not.toContain('thread');
  });

  it('shows channel_display_name when available (no sigil)', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: {
        sd: mkSd({ channel_name: 'general' }),
        content: mkContent({ channel_display_name: 'General Channel' }),
        scheme: 'mattermost',
      },
    });
    expect(wrapper.text()).toContain('General Channel');
    expect(wrapper.text()).not.toContain('~general');
  });

  it('falls back to the bare channel_name when channel_display_name is empty string', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: {
        sd: mkSd({ channel_name: 'general' }),
        content: mkContent({ channel_display_name: '' }),
        scheme: 'mattermost',
      },
    });
    expect(wrapper.text()).toContain('general');
    expect(wrapper.text()).not.toContain('~general');
  });

  // The card knows its channel slug before the content query answers, so the
  // crumb is never blank while a list loads.
  it('shows the channel from the card refs while the content is still loading', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: { sd: mkSd({ channel_name: 'general' }), content: null, scheme: 'https' },
    });
    expect(wrapper.text()).toContain('general');
    expect(wrapper.text()).not.toContain('~general');
    expect(wrapper.find('button[aria-haspopup="menu"]').exists()).toBe(false);
  });

  // Narrow-screen collapse: the leading levels (server, team) move behind a
  // "more" trigger that opens them in a teleported dropdown. The trigger is
  // always in the DOM; CSS hides it on desktop.
  it('renders a collapse trigger that opens the leading levels in a menu', async () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: {
        sd: mkSd(),
        content: mkContent({ team_name: 'myteam', channel_display_name: 'General' }),
        scheme: 'https',
        server: 'Server A',
        serverUrl: 'https://a.example.com',
      },
      attachTo: document.body,
    });
    const trigger = wrapper.find('button[aria-haspopup="menu"]');
    expect(trigger.exists()).toBe(true);
    // Menu (teleported to body) is closed until the trigger is clicked.
    expect(document.querySelector('[role="menu"]')).toBeNull();

    await trigger.trigger('click');
    await wrapper.vm.$nextTick();
    const menu = document.querySelector('[role="menu"]');
    expect(menu).toBeTruthy();
    expect(menu!.textContent).toContain('Server A');
    expect(menu!.textContent).toContain('myteam');

    wrapper.unmount();
  });

  it('has no collapse trigger for DM channels', () => {
    const wrapper = mount(MmSourceBreadcrumb, {
      props: {
        sd: mkSd(),
        content: mkContent({ channel_type: 'D', author_username: 'bob' }),
        scheme: 'https',
      },
    });
    expect(wrapper.find('button[aria-haspopup="menu"]').exists()).toBe(false);
  });
});

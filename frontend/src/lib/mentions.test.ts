import { describe, expect, it } from 'vitest';

import {
  extractMentionUsernames,
  substituteMentions,
  type ResolvedMention,
} from './mentions';

// substituteMentions only reads displayName + url + the map key; the rest of
// ResolvedMention drives the profile card. Helper keeps fixtures terse.
function rm(displayName: string, url: string | null): ResolvedMention {
  return {
    username: displayName.toLowerCase(),
    userId: 'u',
    displayName,
    position: '',
    avatarVersion: 0,
    url,
  };
}

describe('extractMentionUsernames', () => {
  it('returns unique, lowercased usernames', () => {
    expect(extractMentionUsernames('hi @Alice and @bob and @alice')).toEqual([
      'alice',
      'bob',
    ]);
  });

  it('does not treat an email address as a mention', () => {
    expect(extractMentionUsernames('mail me at sam@example.com please')).toEqual([]);
  });

  it('matches after an opening bracket / quote', () => {
    expect(extractMentionUsernames('(@alice) "@bob"')).toEqual(['alice', 'bob']);
  });

  it('stops the username before trailing punctuation', () => {
    expect(extractMentionUsernames('thanks @alice. and @bob-dev, ok')).toEqual([
      'alice',
      'bob-dev',
    ]);
  });

  it('keeps dot/hyphen-joined usernames intact', () => {
    expect(extractMentionUsernames('@jan.de.vries @a-b')).toEqual([
      'jan.de.vries',
      'a-b',
    ]);
  });

  it('excludes the special @here/@channel/@all mentions', () => {
    expect(extractMentionUsernames('@here @channel @all @realuser')).toEqual([
      'realuser',
    ]);
  });

  it('skips mentions inside code spans and fenced blocks', () => {
    expect(extractMentionUsernames('`@alice` and ```\n@bob\n``` but @carol')).toEqual([
      'carol',
    ]);
  });

  it('returns [] fast when there is no @', () => {
    expect(extractMentionUsernames('no mentions here')).toEqual([]);
  });
});

describe('substituteMentions', () => {
  it('renders a resolved mention as a button, preserving the boundary char', () => {
    const out = substituteMentions('(@alice)', {
      alice: rm('Alice A', 'https://mm/t/messages/@alice'),
    });
    expect(out).toBe(
      '(<button type="button" class="mm-mention" ' +
        'data-mm-user="alice">@Alice A</button>)',
    );
  });

  it('still a button when there is no URL (link lives in the card)', () => {
    const out = substituteMentions('hi @bob', { bob: rm('Bob', null) });
    expect(out).toBe(
      'hi <button type="button" class="mm-mention" data-mm-user="bob">@Bob</button>',
    );
  });

  it('leaves unresolved mentions untouched', () => {
    const out = substituteMentions('@alice @ghost', { alice: rm('Alice', null) });
    expect(out).toContain('@ghost');
    expect(out).toContain(
      '<button type="button" class="mm-mention" data-mm-user="alice">@Alice</button>',
    );
  });

  it('html-escapes the display name (no breakout from the button)', () => {
    const out = substituteMentions('@x', { x: rm('<b>"evil"</b>', null) });
    expect(out).not.toMatch(/<b>/);
    expect(out).toContain('&lt;b&gt;');
    // url is no longer injected into the mention markup at all
    expect(out).not.toContain('href');
  });

  it('does not rewrite a mention inside a code span', () => {
    const out = substituteMentions('use `@alice` here', { alice: rm('Alice', null) });
    expect(out).toBe('use `@alice` here');
  });

  it('wraps @here/@channel/@all as a non-interactive special, no lookup', () => {
    const out = substituteMentions('@here and @channel and @all', {});
    expect(out).toBe(
      '<span class="mm-mention mm-special">@here</span> and ' +
        '<span class="mm-mention mm-special">@channel</span> and ' +
        '<span class="mm-mention mm-special">@all</span>',
    );
    expect(out).not.toContain('data-mm-user');
  });

  it('leaves prototype-chain tokens literal (@__proto__/@constructor)', () => {
    const out = substituteMentions('hi @__proto__ and @constructor and @toString', {});
    expect(out).toBe('hi @__proto__ and @constructor and @toString');
    expect(out).not.toContain('mm-mention');
  });
});

// @vitest-environment jsdom
// DOMPurify is developed and tested against jsdom; happy-dom (the project-wide
// default, kept for NLDD Lit components) mis-applies DOMPurify's allow-lists on
// 3.4.11+ - block tags get unwrapped and class= leaks through. jsdom reflects
// real-browser sanitization, so the trust-boundary assertions below stay honest.
import { describe, expect, it } from 'vitest';

import { renderSafeMarkdown } from './markdown';
import type { ResolvedMention } from './mentions';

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

describe('renderSafeMarkdown', () => {
  it('strips class attributes from inline HTML', () => {
    const out = renderSafeMarkdown('<span class="evil">hello</span>');
    expect(out).not.toMatch(/class=/);
    expect(out).toMatch(/hello/);
  });

  it('keeps href / target / rel on links', () => {
    const out = renderSafeMarkdown('[example](https://example.com)');
    expect(out).toMatch(/href="https:\/\/example.com"/);
    expect(out).toMatch(/target="_blank"/);
    expect(out).toMatch(/rel="noopener noreferrer"/);
  });

  it('keeps GFM task-list checkboxes (type / checked / disabled)', () => {
    const out = renderSafeMarkdown('- [x] done\n- [ ] todo');
    expect(out).toMatch(/type="checkbox"/);
    expect(out).toMatch(/checked/);
    expect(out).toMatch(/disabled/);
    expect(out).not.toMatch(/class=/);
  });

  it('substitutes emoji shortcodes', () => {
    const out = renderSafeMarkdown(':see_no_evil:');
    expect(out).toContain('🙈');
  });

  describe('Mattermost-tolerant emphasis (whitespace inside delimiters)', () => {
    it('bolds **text ** with a trailing inner space', () => {
      const out = renderSafeMarkdown('**Digilab Goes Dutch Design Week **');
      expect(out).toMatch(/<strong>Digilab Goes Dutch Design Week<\/strong>/);
      expect(out).not.toContain('**');
    });

    it('bolds ** text ** with spaces on both sides', () => {
      const out = renderSafeMarkdown('zie ** vet woord ** hier');
      expect(out).toMatch(/<strong>vet woord<\/strong>/);
      expect(out).not.toContain('**');
    });

    it('handles __text __ underscore bold', () => {
      const out = renderSafeMarkdown('__klaar __');
      expect(out).toMatch(/<strong>klaar<\/strong>/);
    });

    it('handles ~~text ~~ strikethrough', () => {
      const out = renderSafeMarkdown('~~vervallen ~~');
      expect(out).toMatch(/<(del|s)>vervallen<\/(del|s)>/);
      expect(out).not.toContain('~~');
    });

    it('leaves well-formed **bold** unchanged', () => {
      const out = renderSafeMarkdown('een **vet** woord');
      expect(out).toMatch(/een <strong>vet<\/strong> woord/);
    });

    it('does not touch ** inside an inline code span', () => {
      const out = renderSafeMarkdown('gebruik `arr**2 **x` letterlijk');
      expect(out).toMatch(/<code>arr\*\*2 \*\*x<\/code>/);
      expect(out).not.toMatch(/<strong>/);
    });

    it('does not turn an unpaired ** glob into bold', () => {
      const out = renderSafeMarkdown('match **/*.ts files');
      expect(out).not.toMatch(/<strong>/);
      expect(out).toContain('**/*.ts');
    });

    it('preserves ** inside a fenced code block', () => {
      const out = renderSafeMarkdown('```\nx = a **2 **b\n```');
      expect(out).toMatch(/<pre>/);
      expect(out).toContain('a **2 **b');
      expect(out).not.toMatch(/<strong>/);
    });
  });

  describe('<input>', () => {
    it('keeps a task-list checkbox, which cannot be ticked', () => {
      const out = renderSafeMarkdown('- [x] klaar\n- [ ] nog niet');
      const doc = new DOMParser().parseFromString(out, 'text/html');
      const boxes = [...doc.querySelectorAll('input')];

      expect(boxes.map((b) => b.getAttribute('type'))).toEqual(['checkbox', 'checkbox']);
      expect(boxes.every((b) => b.hasAttribute('disabled'))).toBe(true);
    });

    it('drops any other input, a text field the sender would draw into Waggle', () => {
      const out = renderSafeMarkdown('voor <input> na <input type="text"> <input type="password">');

      expect(out).not.toContain('<input');
      expect(out).toContain('voor');
      expect(out).toContain('na');
    });
  });

  describe('@-mention resolution (issue #164)', () => {
    it('renders a resolved mention as a keyboard-operable button', () => {
      const out = renderSafeMarkdown('hoi @alice!', {
        alice: rm('Alice A', 'https://mm.example.org/t/messages/@alice'),
      });
      expect(out).toMatch(/<button type="button" class="mm-mention"/);
      expect(out).toMatch(/data-mm-user="alice"/);
      expect(out).toContain('@Alice A');
      // the MM link lives in the profile card, never in the message markup
      expect(out).not.toMatch(/href=/);
    });

    it('renders the mention as a button even without a URL', () => {
      const out = renderSafeMarkdown('@bob said hi', { bob: rm('Bob B', null) });
      expect(out).toMatch(
        /<button type="button" class="mm-mention" data-mm-user="bob">@Bob B<\/button>/,
      );
    });

    it('renders a resolved name as plain text when mentions are not interactive', () => {
      const out = renderSafeMarkdown(
        '@bob said hi',
        { bob: rm('Bob B', null) },
        undefined,
        { interactiveMentions: false },
      );
      expect(out).toContain('<span class="mm-mention mm-name">@Bob B</span>');
      expect(out).not.toMatch(/<button|data-mm-user/);
    });

    it('leaves unresolved / unknown mentions literal', () => {
      const out = renderSafeMarkdown('@alice and @ghost', {
        alice: rm('Alice A', null),
      });
      expect(out).toContain('@ghost');
      expect(out).not.toMatch(/mm-mention[^>]*>@ghost/);
    });

    it('escapes a malicious display name (no XSS via mention)', () => {
      const out = renderSafeMarkdown('@x here', {
        x: rm('<img src=x onerror=alert(1)>', null),
      });
      // The payload survives only as inert, escaped text - never as a tag.
      expect(out).not.toMatch(/<img/);
      expect(out).toContain('&lt;img');
    });

    it('does not allow a non-mm-mention class through the gate', () => {
      const out = renderSafeMarkdown('<span class="evil">hi</span>');
      expect(out).not.toMatch(/class=/);
      expect(out).toContain('hi');
    });

    it('is unchanged when no mention map is passed', () => {
      const out = renderSafeMarkdown('hoi @alice');
      expect(out).not.toMatch(/mm-mention/);
      expect(out).toContain('@alice');
    });

    it('renders @here/@channel/@all as a non-interactive highlight', () => {
      const out = renderSafeMarkdown('let op @here en @channel en @all', {});
      expect(out).toContain('<span class="mm-mention mm-special">@here</span>');
      expect(out).toContain('<span class="mm-mention mm-special">@channel</span>');
      expect(out).toContain('<span class="mm-mention mm-special">@all</span>');
      // Never an interactive control or a popover target.
      expect(out).not.toMatch(/data-mm-user/);
      expect(out).not.toMatch(/<(a|button) class="mm-mention/);
    });

    it('does not resolve a mention inside an inline code span', () => {
      const out = renderSafeMarkdown('use `@alice` literally', {
        alice: rm('Alice A', null),
      });
      expect(out).toMatch(/<code>@alice<\/code>/);
      expect(out).not.toMatch(/mm-mention/);
    });
  });

  describe('custom emoji', () => {
    it('renders an unknown :name: as a proxy <img> when accountId is given', () => {
      const out = renderSafeMarkdown('top :partyparrot:', undefined, 'acc-1');
      expect(out).toContain('<img');
      expect(out).toContain('src="/api/mm/emoji/name/partyparrot?account_id=acc-1"');
      expect(out).toContain('alt=":partyparrot:"');
      expect(out).toContain('class="custom-emoji"');
    });

    it('leaves :name: as text when no accountId is given', () => {
      const out = renderSafeMarkdown('top :partyparrot:');
      expect(out).not.toContain('<img');
      expect(out).toContain(':partyparrot:');
    });

    it('still converts a standard :shortcode: to Unicode (not an img)', () => {
      const out = renderSafeMarkdown(':see_no_evil:', undefined, 'acc-1');
      expect(out).not.toContain('<img');
      expect(out).toContain('\u{1F648}');
    });

    it('strips a non-proxy img src that a user typed', () => {
      const out = renderSafeMarkdown('<img src="https://evil.example/x.png" alt="x">', undefined, 'acc-1');
      expect(out).not.toContain('evil.example');
    });

    it('strips a traversal src even under the proxy prefix', () => {
      const out = renderSafeMarkdown('<img src="/api/mm/emoji/../secret.png">', undefined, 'acc-1');
      expect(out).not.toContain('secret.png');
    });

    it('does not treat a URL colon-segment (`urn:li:activity`) as an emoji', () => {
      const url = 'https://www.linkedin.com/feed/update/urn:li:activity:7478404557526581248';
      const out = renderSafeMarkdown(`[post](${url}) is live.`, undefined, 'acc-1');
      // The whole URL must survive as a single link, not be split by an <img>.
      expect(out).toContain(`href="${url}"`);
      expect(out).not.toContain('<img');
      expect(out).not.toContain('/api/mm/emoji/name/li');
    });
  });

  it('does not emojify a real :shortcode: inside a URL', () => {
    const url = 'https://example.com/path/:tada:/end';
    const out = renderSafeMarkdown(`see [x](${url})`);
    expect(out).toContain(`href="${url}"`);
    expect(out).not.toContain('🎉');
  });

  // marked 18.0.9-18.0.13 drop the paragraph after an empty nested quote.
  it.each(['>>\ntekst', '>>>\ntekst', '> citaat\n>>\ntekst'])(
    'keeps the text after an empty nested quote (%j)',
    (input) => {
      expect(renderSafeMarkdown(input)).toContain('tekst');
    },
  );
});

describe('renderSafeMarkdown - message attachments', () => {
  const box = (color: string) =>
    `<div class="mm-attachment" data-mm-color="${color}">\n\n**Titel**\n\ntekst\n\n</div>`;

  it('renders the markdown inside the box and colours its bar', () => {
    const doc = new DOMParser().parseFromString(renderSafeMarkdown(box('#1F6FB2')), 'text/html');
    const div = doc.querySelector('div.mm-attachment') as HTMLElement;
    expect(div).not.toBeNull();
    expect(div.querySelector('strong')?.textContent).toBe('Titel');
    expect(div.style.getPropertyValue('--mm-attachment-color')).toBe('#1F6FB2');
  });

  it.each(['red', '#12345', 'url(x)', '#abc;background:url(x)'])('drops the colour %s', (color) => {
    const html = renderSafeMarkdown(box(color));
    expect(html).toContain('class="mm-attachment"');
    expect(html).not.toContain('data-mm-color');
    expect(html).not.toContain('style=');
  });

  it('keeps a valid colour but no handler smuggled in next to it', () => {
    const html = renderSafeMarkdown(box('#abc" onclick="x'));
    expect(html).toContain('--mm-attachment-color: #abc');
    expect(html).not.toContain('onclick');
  });

  it('lets no other style or class through on a div', () => {
    const html = renderSafeMarkdown('<div class="evil" style="position:fixed">x</div>');
    expect(html).not.toContain('style=');
    expect(html).not.toContain('evil');
  });
});

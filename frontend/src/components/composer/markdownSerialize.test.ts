import { Editor } from '@tiptap/core';
import { describe, expect, it } from 'vitest';

import { buildExtensions } from './tiptap-extensions';
import {
  decodeSerializerEntities,
  getEditorMarkdown,
  tightenTaskLists,
  unescapeLoneTilde,
} from './markdownSerialize';

function makeEditor(initial = '') {
  return new Editor({
    extensions: buildExtensions({ breaks: true, tasks: true, emoji: false }),
    content: initial,
  });
}

describe('decodeSerializerEntities', () => {
  it('decodes the four entities the serialiser introduces', () => {
    expect(decodeSerializerEntities('&gt; quote')).toBe('> quote');
    expect(decodeSerializerEntities('x &gt; y en a &lt; b')).toBe('x > y en a < b');
    expect(decodeSerializerEntities('r&amp;d en &quot;hoi&quot;')).toBe('r&d en "hoi"');
  });

  it('leaves a genuinely-typed entity intact (&amp; decoded last)', () => {
    // A literal `&gt;` the user types is serialised as `&amp;gt;`; decoding
    // must yield `&gt;`, not `>`.
    expect(decodeSerializerEntities('&amp;gt;')).toBe('&gt;');
  });
});

describe('unescapeLoneTilde', () => {
  it('unescapes a single tilde so a ~channel link survives', () => {
    expect(unescapeLoneTilde('in \\~town-square')).toBe('in ~town-square');
  });

  it('keeps a doubled tilde escaped (that one really is markdown)', () => {
    expect(unescapeLoneTilde('\\~\\~geen strike\\~\\~')).toBe('\\~\\~geen strike\\~\\~');
  });

  it('leaves an escaped backslash before a tilde alone', () => {
    expect(unescapeLoneTilde('pad \\\\\\~backup')).toBe('pad \\\\\\~backup');
  });
});

describe('tightenTaskLists', () => {
  it('collapses every gap in a run of three items, not just the first', () => {
    expect(tightenTaskLists('- [ ] a\n\n- [ ] b\n\n- [x] c')).toBe('- [ ] a\n- [ ] b\n- [x] c');
  });

  it('keeps nested task items tight too', () => {
    expect(tightenTaskLists('- [ ] a\n\n  - [x] nested')).toBe('- [ ] a\n  - [x] nested');
  });

  it('leaves a blank line between a task item and a paragraph', () => {
    expect(tightenTaskLists('- [ ] a\n\ngewone alinea')).toBe('- [ ] a\n\ngewone alinea');
  });

  it('leaves a blank line between a paragraph and a task item', () => {
    expect(tightenTaskLists('alinea\n\n- [ ] a')).toBe('alinea\n\n- [ ] a');
  });

  it('leaves an ordinary bullet list alone', () => {
    expect(tightenTaskLists('- een\n\n- twee')).toBe('- een\n\n- twee');
  });
});

describe('getEditorMarkdown - Mattermost-ready output', () => {
  it('keeps a `>` blockquote literal so Mattermost renders a quote', () => {
    // A paragraph whose text starts with `>` (input-rule did not fire, e.g.
    // pasted) must serialise to a literal `>`, not `&gt;`.
    const e = makeEditor('<p>&gt; In de notificatiedienst wordt ook</p>');
    expect(getEditorMarkdown(e)).toBe('> In de notificatiedienst wordt ook');
    e.destroy();
  });

  it('keeps `<`, `>` and `&` literal in running text', () => {
    const e = makeEditor('<p>x &gt; y en a &lt; b en r&amp;d</p>');
    expect(getEditorMarkdown(e)).toBe('x > y en a < b en r&d');
    e.destroy();
  });

  it('still serialises a real blockquote node to `> ...`', () => {
    const e = makeEditor('<blockquote><p>Geciteerd</p></blockquote>');
    expect(getEditorMarkdown(e)).toBe('> Geciteerd');
    e.destroy();
  });

  it('keeps intended markup clean and leaves no HTML entities', () => {
    // Headings, emphasis, code and lists round-trip to clean markdown; the
    // `<`/`>`/`&` inside code are decoded back to literals (MM shows them
    // verbatim in a code block), and no `&lt;`/`&gt;`/... leak through.
    const e = makeEditor(
      '<h2>Een kop</h2><p><strong>vet</strong> en <em>cursief</em></p>' +
        '<pre><code>if (a &lt; b &amp;&amp; c &gt; d) {}</code></pre>' +
        '<ul><li>een</li></ul>',
    );
    const md = getEditorMarkdown(e);
    expect(md).toContain('## Een kop');
    expect(md).toContain('**vet** en *cursief*');
    expect(md).toContain('if (a < b && c > d) {}');
    expect(md).toContain('- een');
    expect(md).not.toMatch(/&(lt|gt|amp|quot);/);
    e.destroy();
  });

  it('leaves a ~channel reference unescaped so Mattermost linkifies it', () => {
    // `~town-square` is Mattermost's channel-link syntax. tiptap-markdown
    // escapes `~` because GFM uses it for strikethrough, but a LONE tilde has
    // no markdown meaning - the escape only stops MM autolinking the channel.
    const e = makeEditor('<p>@robbert in ~town-square :tada:</p>');
    expect(getEditorMarkdown(e)).toBe('@robbert in ~town-square :tada:');
    e.destroy();
  });

  it('keeps a literal ~~ escaped so it does not turn into strikethrough', () => {
    // A doubled tilde IS markdown, so its escape has to survive.
    const e = makeEditor('<p>typ ~~zo~~ om door te halen</p>');
    expect(getEditorMarkdown(e)).toBe('typ \\~\\~zo\\~\\~ om door te halen');
    e.destroy();
  });

  it('leaves a typed backslash-tilde alone', () => {
    // The serialiser emits `\\` (escaped backslash) + a bare `~`. Without the
    // lookbehind the lone-tilde rule eats that backslash and the user's `\~`
    // silently becomes `~`.
    // Serialised as `\\` (escaped backslash) + `\~` (escaped tilde); Mattermost
    // renders that back as the literal `\~` the user typed.
    const e = makeEditor('<p>pad \\~backup</p>');
    expect(getEditorMarkdown(e)).toBe('pad \\\\\\~backup');
    e.destroy();
  });

  it('keeps a task list tight (no blank line between items)', () => {
    // tiptap-markdown emits a blank line between task-list items, which makes
    // it a loose list: Mattermost then renders each item in its own paragraph,
    // with extra spacing the user never asked for.
    const e = makeEditor(
      '<ul data-type="taskList">' +
        '<li data-type="taskItem" data-checked="false"><div><p>todo</p></div></li>' +
        '<li data-type="taskItem" data-checked="true"><div><p>done</p></div></li>' +
        '</ul>',
    );
    expect(getEditorMarkdown(e)).toBe('- [ ] todo\n- [x] done');
    e.destroy();
  });

  it('keeps a blank line between separate paragraphs', () => {
    const e = makeEditor('<p>een</p><p>twee</p>');
    expect(getEditorMarkdown(e)).toBe('een\n\ntwee');
    e.destroy();
  });

  it('backslash-escapes a literal * and backtick (valid markdown MM renders verbatim)', () => {
    // These are escaped with a backslash, not an HTML entity, so MM shows the
    // literal char - decodeSerializerEntities must NOT touch them.
    const e = makeEditor('<p>2 * 3 en `tik`</p>');
    expect(getEditorMarkdown(e)).toBe('2 \\* 3 en \\`tik\\`');
    e.destroy();
  });
});

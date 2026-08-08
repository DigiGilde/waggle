export interface MarkdownFixture {
  /** Short name used in test titles. */
  name: string;
  /** Markdown input that gets loaded into the editor. */
  markdown: string;
  /**
   * Expected markdown coming back out of `editor.storage.markdown.getMarkdown()`
   * after a round-trip. `tiptap-markdown` occasionally normalises whitespace
   * or quotes — if so, this captures the post-normalisation form.
   */
  expectedRoundTrip: string;
}

export const MD_MM_FIXTURES: readonly MarkdownFixture[] = [
  {
    name: 'bold + italic + strike',
    markdown: '**vet**, *schuin*, ~~doorstreept~~',
    expectedRoundTrip: '**vet**, *schuin*, ~~doorstreept~~',
  },
  {
    name: 'inline code + link',
    markdown: 'zie `readSafeMarkdown()` in [markdown.ts](https://example.org)',
    expectedRoundTrip: 'zie `readSafeMarkdown()` in [markdown.ts](https://example.org)',
  },
  {
    name: 'code block with language',
    markdown: '```python\nprint("hi")\n```',
    expectedRoundTrip: '```python\nprint("hi")\n```',
  },
  {
    name: 'nested bullet list',
    markdown: '- item\n- item 2\n  - nested',
    expectedRoundTrip: '- item\n- item 2\n  - nested',
  },
  {
    name: 'ordered list',
    markdown: '1. een\n2. twee',
    expectedRoundTrip: '1. een\n2. twee',
  },
  {
    name: 'task list',
    // tiptap-markdown inserts a blank line between task-list items, which makes
    // it a loose list; tightenTaskLists takes it back out (see
    // markdownSerialize.ts).
    markdown: '- [ ] todo\n- [x] done',
    expectedRoundTrip: '- [ ] todo\n- [x] done',
  },
  {
    name: 'blockquote',
    // Single blockquote with a hard break between the lines round-trips as
    // a plain newline (see MmFriendlyHardBreak in tiptap-extensions.ts -
    // upstream `\\\n` shows up as a literal backslash in Mattermost).
    markdown: '> blockquote\n> tweede regel',
    expectedRoundTrip: '> blockquote\n> tweede regel',
  },
  {
    name: 'mention + channel + shortcode (plain text through)',
    // tiptap-markdown escapes "~" because it is a GFM strikethrough delimiter;
    // unescapeLoneTilde takes it back off so Mattermost still autolinks the
    // channel (see markdownSerialize.ts).
    markdown: '@robbert in ~town-square :tada:',
    expectedRoundTrip: '@robbert in ~town-square :tada:',
  },
  {
    name: 'hard break (two-space newline)',
    // CommonMark two-space hard break round-trips as a plain newline; see
    // MmFriendlyHardBreak in tiptap-extensions.ts for why we emit `\n`
    // instead of upstream's `\\\n`.
    markdown: 'regel een  \nregel twee',
    expectedRoundTrip: 'regel een\nregel twee',
  },
  {
    name: 'unicode emoji',
    markdown: '🎉 feestje',
    expectedRoundTrip: '🎉 feestje',
  },
  {
    name: 'heading H2',
    markdown: '## Onderwerp\n\ncontent',
    expectedRoundTrip: '## Onderwerp\n\ncontent',
  },
] as const;

import type { Editor } from '@tiptap/core';
import type { EditorState } from '@tiptap/pm/state';

// Editor-mutating toolbar actions, kept out of the Vue component so they stay
// unit-testable against a real editor (the NLDD web-components the toolbar
// renders do not boot in happy-dom). The link + attachment buttons are NOT here:
// they emit to the parent rather than mutating the editor.

export interface FormatItem {
  /** stable key (data-testid, active-set membership) */
  key: string;
  /** NLDD icon name (aliases resolve, e.g. code/blockquote); '' when a custom
   * inline SVG is used instead (NLDD has no strikethrough icon). */
  icon: string;
  /** Custom-icon marker for items NLDD has no icon for (e.g. 'strike'). */
  customIcon?: string;
  /** Render the icon a step smaller. NLDD's letterform icons (bold/italic) fill
   * their viewBox more than the line-icons, so they look oversized at the same
   * button size; pin them to 16px for optical balance. */
  small?: boolean;
  /** Dutch accessible label / tooltip */
  label: string;
  /** mark/node name for isActive() */
  active: string;
  /** true for the first item of the block-format group (divider goes before it) */
  groupStart?: boolean;
  /** Collapses into the "..." overflow menu on narrow widths (vs. always-inline
   * essentials like bold/italic). */
  overflow?: boolean;
  run: (editor: Editor) => void;
}

export const FORMAT_ITEMS: FormatItem[] = [
  { key: 'bold', icon: 'bold', label: 'Vet', active: 'bold', small: true, run: (e) => e.chain().focus().toggleBold().run() },
  { key: 'italic', icon: 'italic', label: 'Cursief', active: 'italic', small: true, run: (e) => e.chain().focus().toggleItalic().run() },
  { key: 'strike', icon: '', customIcon: 'strike', label: 'Doorhalen', active: 'strike', overflow: true, run: (e) => e.chain().focus().toggleStrike().run() },
  { key: 'code', icon: 'code', label: 'Code', active: 'code', overflow: true, run: (e) => e.chain().focus().toggleCode().run() },
  { key: 'bulletList', icon: 'bullet-list', label: 'Opsomming', active: 'bulletList', groupStart: true, overflow: true, run: (e) => e.chain().focus().toggleBulletList().run() },
  { key: 'orderedList', icon: 'numbered-list', label: 'Genummerde lijst', active: 'orderedList', overflow: true, run: (e) => e.chain().focus().toggleOrderedList().run() },
  { key: 'blockquote', icon: 'blockquote', label: 'Citaat', active: 'blockquote', overflow: true, run: (e) => e.chain().focus().toggleBlockquote().run() },
  { key: 'codeBlock', icon: 'stack-code', label: 'Codeblok', active: 'codeBlock', overflow: true, run: (e) => e.chain().focus().toggleCodeBlock().run() },
];

/** Items that stay inline at every width (bold/italic). */
export const PRIMARY_FORMAT_ITEMS = FORMAT_ITEMS.filter((i) => !i.overflow);
/** Items that collapse into the overflow menu on narrow widths. */
export const OVERFLOW_FORMAT_ITEMS = FORMAT_ITEMS.filter((i) => i.overflow);

export function runFormat(editor: Editor, key: string): void {
  FORMAT_ITEMS.find((i) => i.key === key)?.run(editor);
}

export function activeFormatKeys(editor: Editor): Set<string> {
  const set = new Set<string>();
  for (const item of FORMAT_ITEMS) {
    if (editor.isActive(item.active)) set.add(item.key);
  }
  return set;
}

export const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const;
export type HeadingLevel = (typeof HEADING_LEVELS)[number];
/** 0 = paragraph, 1-6 = heading level. */
export type BlockLevel = 0 | HeadingLevel;

export function setBlockLevel(editor: Editor, level: BlockLevel): void {
  if (level === 0) {
    editor.chain().focus().setParagraph().run();
  } else {
    editor.chain().focus().toggleHeading({ level }).run();
  }
}

// --- Link helpers ---

const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const MAILTO_TEL = /^(mailto|tel):/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Turn a typed link value into a usable href: leave full URLs and mailto:/tel:
 * alone, make a bare e-mail address a `mailto:` link, and default everything
 * else to `https://` (so `google.com` becomes `https://google.com`).
 */
export function normalizeLinkHref(input: string): string {
  const url = input.trim();
  if (!url) return '';
  if (HAS_SCHEME.test(url) || MAILTO_TEL.test(url)) return url;
  if (EMAIL.test(url)) return `mailto:${url}`;
  return `https://${url}`;
}

/**
 * The non-whitespace range around the cursor (the "word"), or null when the
 * cursor sits in whitespace. Lets a link with no selection attach to the word
 * the caret is in instead of inserting a bare URL.
 */
export function wordRangeAt(state: EditorState): { from: number; to: number } | null {
  const { $from } = state.selection;
  const text = $from.parent.textContent;
  const offset = $from.parentOffset;
  let start = offset;
  let end = offset;
  while (start > 0 && /\S/.test(text[start - 1])) start--;
  while (end < text.length && /\S/.test(text[end])) end++;
  if (start === end) return null;
  const base = $from.pos - offset;
  return { from: base + start, to: base + end };
}

export function activeHeadingLevel(editor: Editor): BlockLevel {
  // getAttributes is reliable where isActive('heading', {level}) is flaky under
  // a full-document selection; returns {} (no level) for a paragraph.
  const level = editor.getAttributes('heading').level as number | undefined;
  return (HEADING_LEVELS as readonly number[]).includes(level ?? 0) ? (level as BlockLevel) : 0;
}

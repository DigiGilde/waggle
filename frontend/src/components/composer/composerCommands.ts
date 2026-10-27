// The toolbar's button set, as data. The command each key runs lives on the
// editor element (WaggleTextEditor.runFormat).
import type { ShortcutId } from '../../lib/shortcuts';

export interface FormatItem {
  /** stable key (data-testid, active-set membership, the command to run) */
  key: string;
  /** NLDD icon name (aliases resolve, e.g. code/blockquote). */
  icon: string;
  /** Dutch accessible label / tooltip */
  label: string;
  /** Collapses into the "..." overflow menu on narrow widths. */
  overflow?: boolean;
  shortcut?: ShortcutId;
}

export const FORMAT_ITEMS: FormatItem[] = [
  { key: 'bold', icon: 'bold', label: 'Vet', shortcut: 'editor.bold' },
  { key: 'italic', icon: 'italic', label: 'Cursief', shortcut: 'editor.italic' },
  { key: 'strike', icon: 'strikethrough', label: 'Doorhalen', overflow: true },
  { key: 'code', icon: 'code', label: 'Code', overflow: true, shortcut: 'editor.code' },
  { key: 'bulletList', icon: 'bullet-list', label: 'Opsomming', overflow: true },
  { key: 'orderedList', icon: 'numbered-list', label: 'Genummerde lijst', overflow: true },
  { key: 'blockquote', icon: 'blockquote', label: 'Citaat', overflow: true },
  { key: 'codeBlock', icon: 'code-block', label: 'Codeblok', overflow: true },
];

/** Items that stay inline at every width (bold/italic). */
export const PRIMARY_FORMAT_ITEMS = FORMAT_ITEMS.filter((i) => !i.overflow);
/** Items that collapse into the overflow menu on narrow widths. */
export const OVERFLOW_FORMAT_ITEMS = FORMAT_ITEMS.filter((i) => i.overflow);

/**
 * Minimum lines for a composer that opens as its own workspace (new message,
 * notes) rather than growing inline under a thread.
 */
export const COMPOSER_WORKSPACE_ROWS = 5;

/** The insert group: actions that open something rather than toggle a format. */
export const INSERT_ITEMS: readonly {
  key: 'link' | 'attach' | 'emoji';
  icon: string;
  label: string;
  accessible: string;
  shortcut?: ShortcutId;
}[] = [
  { key: 'link', icon: 'link', label: 'Link', accessible: 'Link toevoegen', shortcut: 'editor.link' },
  { key: 'attach', icon: 'paperclip', label: 'Bijlage', accessible: 'Bijlage toevoegen' },
  { key: 'emoji', icon: 'face-smiling', label: 'Emoji', accessible: 'Emoji toevoegen' },
];

export const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const;
export type HeadingLevel = (typeof HEADING_LEVELS)[number];
/** 0 = paragraph, 1-6 = heading level. */
export type BlockLevel = 0 | HeadingLevel;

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

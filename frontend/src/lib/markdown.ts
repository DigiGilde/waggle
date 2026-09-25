import DOMPurify from 'dompurify';
import { marked } from 'marked';

import { customEmojiImageUrl, emojiFromName } from './emojiLookup';
import { substituteMentions, type MentionMap } from './mentions';

// Marked config: GFM, line-breaks, no HTML embed (DOMPurify will strip anyway).
marked.setOptions({ gfm: true, breaks: true });

// Ensure ALL rendered links open in a new tab and don't leak their
// `window.opener`. The hook is registered once globally — DOMPurify
// applies it to every sanitize call.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
  // The only inline style DOMPurify lets through, from a hex code checked below.
  const color = node.getAttribute('data-mm-color');
  if (node.tagName === 'DIV' && color && MM_COLOR_RE.test(color)) {
    (node as HTMLElement).style.setProperty('--mm-attachment-color', color);
  }
  if (node.tagName === 'INPUT') node.setAttribute('disabled', '');
});

// <input> is allowed for one thing, the checkbox of a GFM task list. Any other
// input in a message would be a text field the sender drew into Waggle.
DOMPurify.addHook('uponSanitizeElement', (node, data) => {
  if (data.tagName === 'input' && (node as Element).getAttribute('type') !== 'checkbox') {
    node.parentNode?.removeChild(node);
  }
});

// XSS gate: keep class/data-mm-user ONLY for the exact values the mention/emoji
// passes inject; any other class=/data-* in a message is still stripped.
const MM_USER_RE = /^[a-z0-9._-]{1,64}$/;
const MM_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const MM_CLASS = new Set([
  'mm-mention',
  'mm-mention mm-special',
  'mm-mention mm-name',
  'custom-emoji',
  'mm-attachment',
]);
DOMPurify.addHook('uponSanitizeAttribute', (_node, data) => {
  if (data.attrName === 'class' && MM_CLASS.has(data.attrValue)) {
    data.forceKeepAttr = true;
  } else if (data.attrName === 'data-mm-user' && MM_USER_RE.test(data.attrValue)) {
    data.forceKeepAttr = true;
  } else if (data.attrName === 'data-mm-color') {
    // data-* survives by default, so an unchecked colour has to go explicitly.
    data.keepAttr = MM_COLOR_RE.test(data.attrValue);
  } else if (
    data.attrName === 'src' &&
    (!data.attrValue.startsWith('/api/mm/emoji/') || data.attrValue.includes('..'))
  ) {
    // Only the custom-emoji proxy may set an <img> src; strip anything else,
    // including normalizable path-traversal attempts.
    data.keepAttr = false;
  }
});

// Match `:shortcode:` tokens. Shortcodes are alphanumeric/underscore/+/-,
// matching the format used by Mattermost / Slack / GitHub.
export const SHORTCODE_RE = /:([a-zA-Z0-9_+-]+):/g;

// Bare URLs (GFM auto-links) and markdown link/image destinations. Emoji
// shortcode substitution must skip these: a LinkedIn permalink like
// `.../urn:li:activity:123` contains `:li:`, which would otherwise be rewritten
// as an emoji and shatter the link. Matches Mattermost, which parses links first.
const URL_RE = /(?:https?:\/\/|www\.)[^\s<>]+/gi;

// Apply `replacer` only to the parts of `src` that fall outside a URL, leaving
// URL spans verbatim. Same split-and-transform shape as relaxMattermostEmphasis.
function replaceOutsideUrls(src: string, replacer: (segment: string) => string): string {
  let out = '';
  let last = 0;
  for (const m of src.matchAll(URL_RE)) {
    out += replacer(src.slice(last, m.index));
    out += m[0];
    last = m.index + m[0].length;
  }
  return out + replacer(src.slice(last));
}

/**
 * Convert Mattermost-style emoji shortcodes (`:see_no_evil:`, `:+1:`) to
 * Unicode emoji. Null-safe: empty/missing input yields an empty string.
 * Unknown shortcodes are left as-is.
 *
 * Shared helper so the markdown render pipeline and plain-text previews
 * use the same conversion. Shortcodes inside URLs are left alone (a colon
 * segment like `urn:li:activity` is not an emoji); code blocks are not yet
 * protected - same limitation as in v1.
 */
export function emojify(src: string | null | undefined): string {
  if (!src) return '';
  return replaceOutsideUrls(src, (segment) =>
    segment.replace(SHORTCODE_RE, (match, name: string) => {
      const emoji = emojiFromName(name);
      // emojiFromName returns `:name:` when unknown; treat that as no match.
      return emoji.startsWith(':') && emoji.endsWith(':') ? match : emoji;
    }),
  );
}

// After emojify(), any remaining :name: is a non-Unicode (maybe custom) emoji.
// Render it as an <img> to the proxy; alt=":name:" is the graceful fallback the
// browser shows if the image 404s (sanitized HTML has no @error handler).
function substituteCustomEmoji(src: string, accountId: string): string {
  return replaceOutsideUrls(src, (segment) =>
    segment.replace(SHORTCODE_RE, (match, name: string) => {
      if (!emojiFromName(name).startsWith(':')) return match; // known Unicode (defensive)
      const url = customEmojiImageUrl(name, accountId);
      return `<img class="custom-emoji" src="${url}" alt=":${name}:" />`;
    }),
  );
}

// Strong (`**`/`__`) and strikethrough (`~~`) delimiter pairs whose inner
// edge has whitespace touching the delimiter. CommonMark (marked) rejects
// these as emphasis; Mattermost's looser parser accepts them, so messages
// pasted from Mattermost show literal `**text **`. Content is kept to a
// single line and excludes the delimiter char so we never span across a
// different run. Capture groups: 1=open 2=lead-ws 3=content 4=trail-ws
// 5=close.
const RELAX_RULES: ReadonlyArray<RegExp> = [
  /(\*\*)([^\S\r\n]*)([^*\n]*?\S)([^\S\r\n]*)(\*\*)/g,
  /(__)([^\S\r\n]*)([^_\n]*?\S)([^\S\r\n]*)(__)/g,
  /(~~)([^\S\r\n]*)([^~\n]*?\S)([^\S\r\n]*)(~~)/g,
];

// Code spans / fenced blocks: their content is verbatim and must never be
// rewritten (a literal `arr**2 **x` in code stays as typed). Shared with the
// mention pass so `@user` in code is also left alone.
export const CODE_SEGMENT_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~|`+[^`\n]*`+/g;

/**
 * Move whitespace that sits just inside a strong/strikethrough delimiter
 * pair to the outside (`**text **` -> `**text** `) so CommonMark renders
 * it bold, matching how Mattermost displays the same source. Skips code
 * spans and fenced blocks entirely.
 */
export function relaxMattermostEmphasis(src: string): string {
  const relax = (segment: string): string =>
    RELAX_RULES.reduce((s, re) => s.replace(re, '$2$1$3$5$4'), segment);

  let out = '';
  let last = 0;
  for (const m of src.matchAll(CODE_SEGMENT_RE)) {
    out += relax(src.slice(last, m.index));
    out += m[0];
    last = m.index + m[0].length;
  }
  return out + relax(src.slice(last));
}

/**
 * Parse markdown into sanitized HTML that is safe to render via
 * `dangerouslySetInnerHTML`. Shared pipeline used by both the card-details
 * modal and the reading-list preview to avoid duplicated config.
 *
 * `mentions` (optional): matching `@username` tokens become styled buttons.
 * `accountId` (optional): remaining `:name:` after emojify become proxy `<img>`.
 * `interactiveMentions: false` draws resolved names as text, not buttons.
 * Both substitutions inject HTML; DOMPurify below is the trust boundary.
 */
export function renderSafeMarkdown(
  src: string,
  mentions?: MentionMap,
  accountId?: string | null,
  { interactiveMentions = true }: { interactiveMentions?: boolean } = {},
): string {
  let withEmoji = relaxMattermostEmphasis(emojify(src));
  if (accountId) withEmoji = substituteCustomEmoji(withEmoji, accountId);
  if (mentions) {
    withEmoji = substituteMentions(withEmoji, mentions, { interactive: interactiveMentions });
  }
  const raw = marked.parse(withEmoji) as string;
  return DOMPurify.sanitize(raw, {
    ALLOWED_TAGS: [
      'p', 'em', 'strong', 'code', 'pre', 'a', 'ul', 'ol', 'li',
      'blockquote', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'hr', 'del', 's', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
      // notes-only marks: underline (<u>) and highlight (<mark>)
      'u', 'mark',
      // GFM task-list checkboxes (rendered by marked inside <li>). Static only:
      // users can't toggle them in a rendered post — MM behaves the same way.
      'input',
      // mention markup: <button class="mm-mention"> (resolved) +
      // <span class="mm-mention mm-special"> (@here/@channel/@all). class/
      // data-mm-user are gated by the hook above; `type` already allowed.
      'span', 'button',
      // custom emoji images (src gated to the proxy by the hook above)
      'img',
      // Mattermost message attachments: <div class="mm-attachment" data-mm-color>
      'div',
    ],
    ALLOWED_ATTR: ['href', 'target', 'rel', 'type', 'checked', 'disabled', 'src', 'alt'],
  });
}

import DOMPurify from 'dompurify';
import { marked } from 'marked';

import { emojiFromName } from './emojiLookup';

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
});

// Match `:shortcode:` tokens. Shortcodes are alphanumeric/underscore/+/-,
// matching the format used by Mattermost / Slack / GitHub.
const SHORTCODE_RE = /:([a-zA-Z0-9_+-]+):/g;

/**
 * Convert Mattermost-style emoji shortcodes (`:see_no_evil:`, `:+1:`) to
 * Unicode emoji. Null-safe: empty/missing input yields an empty string.
 * Unknown shortcodes are left as-is.
 *
 * Shared helper so the markdown render pipeline and plain-text previews
 * use the same conversion. NB: shortcodes inside URLs or code blocks are
 * also replaced - same limitation as in v1.
 */
export function emojify(src: string | null | undefined): string {
  if (!src) return '';
  return src.replace(SHORTCODE_RE, (match, name: string) => {
    const emoji = emojiFromName(name);
    // emojiFromName returns `:name:` when unknown; treat that as no match.
    return emoji.startsWith(':') && emoji.endsWith(':') ? match : emoji;
  });
}

/**
 * Parse markdown into sanitized HTML that is safe to render via
 * `dangerouslySetInnerHTML`. Shared pipeline used by both the card-details
 * modal and the reading-list preview to avoid duplicated config.
 */
export function renderSafeMarkdown(src: string): string {
  const withEmoji = emojify(src);
  const raw = marked.parse(withEmoji) as string;
  return DOMPurify.sanitize(raw, {
    ALLOWED_TAGS: [
      'p', 'em', 'strong', 'code', 'pre', 'a', 'ul', 'ol', 'li',
      'blockquote', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'hr', 'del', 's', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
      // GFM task-list checkboxes (rendered by marked inside <li>). Static only:
      // users can't toggle them in a rendered post — MM behaves the same way.
      'input',
    ],
    ALLOWED_ATTR: ['href', 'target', 'rel', 'type', 'checked', 'disabled'],
  });
}

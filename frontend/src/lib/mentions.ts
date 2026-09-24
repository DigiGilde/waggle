import { CODE_SEGMENT_RE } from './markdown';

/** A resolved channel-member mention, ready to render + profile-card. */
export interface ResolvedMention {
  username: string;
  userId: string;
  displayName: string;
  /** MM job title (free text), may be empty. */
  position: string;
  /** MM last_picture_update; avatar-proxy cache-buster. */
  avatarVersion: number;
  /** MM profile/DM URL under the active scheme, or null when unlinkable. */
  url: string | null;
}

/** Lowercase-username -> resolved mention. Absent key = leave literal. */
export type MentionMap = Record<string, ResolvedMention>;

// `@username`: `@` only after start/space/bracket/quote (not `email@host`);
// dot/hyphen-joined runs so trailing punctuation stays text (`@alice.`).
export const MENTION_RE = /(^|[\s([{<"'])@([a-z0-9_]+(?:[.-][a-z0-9_]+)*)/gi;

// Broadcast keywords, not users: never resolved, only highlighted.
const SPECIAL_MENTIONS = new Set(['here', 'channel', 'all']);

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/** Apply `fn` outside code spans/fences (so `@user` in backticks stays literal). */
function mapOutsideCode(src: string, fn: (text: string) => string): string {
  let out = '';
  let last = 0;
  for (const m of src.matchAll(CODE_SEGMENT_RE)) {
    out += fn(src.slice(last, m.index));
    out += m[0];
    last = m.index + m[0].length;
  }
  return out + fn(src.slice(last));
}

/** Unique lowercased `@username` tokens (code skipped, specials excluded). */
export function extractMentionUsernames(src: string): string[] {
  if (!src || src.indexOf('@') === -1) return [];
  const found = new Set<string>();
  mapOutsideCode(src, (text) => {
    for (const m of text.matchAll(MENTION_RE)) {
      const name = m[2].toLowerCase();
      if (!SPECIAL_MENTIONS.has(name)) found.add(name);
    }
    return text;
  });
  return [...found];
}

/**
 * Replace resolved `@username` tokens with a styled button. Display name is
 * HTML-escaped here (DOMPurify is the second defence); unresolved tokens
 * stay literal.
 *
 * `interactive: false` draws the name as plain text instead: a preview that
 * sits inside a button of its own may not nest a second one.
 */
export function substituteMentions(
  src: string,
  map: MentionMap,
  { interactive = true }: { interactive?: boolean } = {},
): string {
  if (!src || src.indexOf('@') === -1) return src;
  return mapOutsideCode(src, (text) =>
    text.replace(MENTION_RE, (whole, lead: string, name: string) => {
      const key = name.toLowerCase();
      // @here/@channel/@all: highlight only, never resolved.
      if (SPECIAL_MENTIONS.has(key)) {
        return `${lead}<span class="mm-mention mm-special">@${key}</span>`;
      }
      // hasOwn: don't resolve `@__proto__`/`@constructor` via the prototype chain.
      const hit = Object.prototype.hasOwnProperty.call(map, key)
        ? map[key]
        : undefined;
      if (!hit) return whole;
      const label = escapeHtml(`@${hit.displayName}`);
      if (!interactive) return `${lead}<span class="mm-mention mm-name">${label}</span>`;
      // Real <button> = keyboard/SR-operable dialog trigger; data-mm-user
      // maps it back to the resolved user (escaped, DOMPurify-gated).
      const u = ` data-mm-user="${escapeHtml(key)}"`;
      return `${lead}<button type="button" class="mm-mention"${u}>${label}</button>`;
    }),
  );
}

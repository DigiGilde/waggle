import type { ThreadMessage } from '../types/api';

export function authorName(m: ThreadMessage): string {
  return m.author_display_name || m.author_username || 'onbekend';
}

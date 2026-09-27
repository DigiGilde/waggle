import { compareCalver } from './calver';

export interface ReleaseNote {
  version: string;
  body: string;
}

const FILES = import.meta.glob('../content/releases/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

// A second release on one day gets `.1`, then `.2` (release-promote.sh).
const CALVER = /^\d{4}\.\d{1,2}\.\d{1,2}(\.\d+)?$/;

const BLOCK_START = /^\s*([-*+]|\d+\.)\s|^#/;

/** The notes are wrapped at ~80 columns, and SafeMarkdown renders with
 *  `breaks: true` (Mattermost's semantics), which would turn every source
 *  line end into a `<br>`. Joins the lines of a paragraph or list item. */
export function unwrap(body: string): string {
  const out: string[] = [];
  for (const line of body.split('\n')) {
    const prev = out.at(-1);
    if (prev && line.trim() && !prev.startsWith('#') && !BLOCK_START.test(line)) {
      out[out.length - 1] = `${prev} ${line.trim()}`;
    } else {
      out.push(line);
    }
  }
  return out.join('\n');
}

/** Newest first. `unreleased.md` has no version to compare against; it is
 *  renamed to its CalVer name when the release is tagged. */
export function loadReleaseNotes(): ReleaseNote[] {
  return Object.entries(FILES)
    .map(([path, body]) => ({
      version: path.split('/').pop()!.replace(/\.md$/, ''),
      body: unwrap(body),
    }))
    .filter((n) => CALVER.test(n.version))
    .sort((a, b) => compareCalver(b.version, a.version));
}

export function selectUnseenReleases(notes: ReleaseNote[], lastSeen: string | null): ReleaseNote[] {
  if (lastSeen === null) return [];
  return notes.filter((n) => compareCalver(n.version, lastSeen) > 0);
}

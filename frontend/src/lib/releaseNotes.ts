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

/** Newest first. `unreleased.md` has no version to compare against; it is
 *  renamed to its CalVer name when the release is tagged. */
export function loadReleaseNotes(): ReleaseNote[] {
  return Object.entries(FILES)
    .map(([path, body]) => ({
      version: path.split('/').pop()!.replace(/\.md$/, ''),
      body,
    }))
    .filter((n) => CALVER.test(n.version))
    .sort((a, b) => compareCalver(b.version, a.version));
}

export function selectUnseenReleases(notes: ReleaseNote[], lastSeen: string | null): ReleaseNote[] {
  if (lastSeen === null) return [];
  return notes.filter((n) => compareCalver(n.version, lastSeen) > 0);
}

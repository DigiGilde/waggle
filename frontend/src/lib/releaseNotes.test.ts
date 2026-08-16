import { describe, expect, it } from 'vitest';

import { compareCalver } from './calver';
import { loadReleaseNotes, selectUnseenReleases, type ReleaseNote } from './releaseNotes';

const notes: ReleaseNote[] = [
  { version: '2026.8.15', body: 'c' },
  { version: '2026.8.11', body: 'b' },
  { version: '2026.8.7', body: 'a' },
];

describe('selectUnseenReleases', () => {
  it('returns everything above the watermark, newest first', () => {
    expect(selectUnseenReleases(notes, '2026.7.24').map((n) => n.version)).toEqual([
      '2026.8.15',
      '2026.8.11',
      '2026.8.7',
    ]);
  });

  it('excludes the watermark itself', () => {
    expect(selectUnseenReleases(notes, '2026.8.11').map((n) => n.version)).toEqual(['2026.8.15']);
  });

  it('returns nothing when the newest release is already seen', () => {
    expect(selectUnseenReleases(notes, '2026.8.15')).toEqual([]);
  });

  it('returns nothing for a new user', () => {
    // null means the settings row was created after release notes shipped.
    expect(selectUnseenReleases(notes, null)).toEqual([]);
  });
});

describe('loadReleaseNotes', () => {
  it('reads the shipped notes newest first and skips unreleased.md', () => {
    const versions = loadReleaseNotes().map((n) => n.version);
    expect(versions).toContain('2026.8.7');
    expect(versions).toContain('2026.8.11');
    expect(versions).not.toContain('unreleased');
    expect(versions).toEqual([...versions].sort((a, b) => -compareCalver(a, b)));
  });

  it('carries the markdown body', () => {
    const note = loadReleaseNotes().find((n) => n.version === '2026.8.11');
    expect(note?.body).toContain('Sneltoetsen');
  });
});

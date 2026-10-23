import { describe, expect, it } from 'vitest';

import { compareCalver } from './calver';
import {
  groupByDate,
  loadReleaseNotes,
  releaseDaysMarkdown,
  selectUnseenReleases,
  type ReleaseNote,
  unwrap,
} from './releaseNotes';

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

  it('shows a later release on the same day to someone who saw the first', () => {
    const sameDay: ReleaseNote[] = [
      { version: '2026.9.27.1', body: 'b' },
      { version: '2026.9.27', body: 'a' },
    ];
    expect(selectUnseenReleases(sameDay, '2026.9.27').map((n) => n.version)).toEqual([
      '2026.9.27.1',
    ]);
    expect(selectUnseenReleases(sameDay, '2026.9.27.1')).toEqual([]);
  });

  it('returns nothing for a new user', () => {
    // null means the settings row was created after release notes shipped.
    expect(selectUnseenReleases(notes, null)).toEqual([]);
  });
});

describe('loadReleaseNotes', () => {
  it('reads the shipped notes newest first and none that are unreleased', () => {
    const versions = loadReleaseNotes().map((n) => n.version);
    expect(versions).toContain('2026.8.7');
    expect(versions).toContain('2026.8.11');
    expect(versions).not.toContain('unreleased');
    // A second release on one day is YYYY.M.D.1, and it ships too.
    expect(versions).toContain('2026.9.27.1');
    expect(versions).toEqual([...versions].sort((a, b) => -compareCalver(a, b)));
  });

  it('carries the markdown body', () => {
    const note = loadReleaseNotes().find((n) => n.version === '2026.8.11');
    expect(note?.body).toContain('Sneltoetsen');
  });
});

describe('unwrap', () => {
  it('joins the lines of a paragraph and of a list item, not the blocks', () => {
    const source = [
      '#### Kop',
      '',
      'Eerste regel',
      'loopt door.',
      '',
      '1. Stap een',
      '   gaat verder.',
      '2. Stap twee',
      '- Punt',
    ].join('\n');
    expect(unwrap(source).split('\n')).toEqual([
      '#### Kop',
      '',
      'Eerste regel loopt door.',
      '',
      '1. Stap een gaat verder.',
      '2. Stap twee',
      '- Punt',
    ]);
  });
});

describe('releaseDaysMarkdown', () => {
  it('heads each day and puts the note headings one level below it', () => {
    const days = groupByDate([
      { version: '2026.9.27.1', body: '#### Middag\n\nTekst.' },
      { version: '2026.9.27', body: '#### Ochtend\n\n##### Detail' },
    ]);
    expect(releaseDaysMarkdown(days, 2).split('\n\n')).toEqual([
      '## 27 september 2026',
      '### Middag',
      'Tekst.',
      '### Ochtend',
      '#### Detail',
    ]);
    expect(releaseDaysMarkdown(days, 3)).toMatch(/^### 27 september 2026\n\n#### Middag/);
  });
});

describe('groupByDate', () => {
  it('puts the releases of one day under one date, keeping their order', () => {
    const days = groupByDate([
      { version: '2026.9.27.5', body: 'middag' },
      { version: '2026.9.27.1', body: 'ochtend' },
      { version: '2026.9.26', body: 'gisteren' },
    ]);
    expect(days.map((d) => d.date)).toEqual(['27 september 2026', '26 september 2026']);
    expect(days[0].notes.map((n) => n.body)).toEqual(['middag', 'ochtend']);
  });
});

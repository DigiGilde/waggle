import { calverToDate, compareCalver } from './calver';

export interface ReleaseNote {
  version: string;
  body: string;
}

const FILES = import.meta.glob('../content/releases/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

// A second release on one day gets `.1`, then `.2` (next-calver-tag.sh).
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

/** Newest first. Notes not yet released are `changelog.d/*.note.md`, outside
 *  this glob; release-prepare.sh joins them into `<version>.md`. */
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

export function formatReleaseDate(version: string): string {
  return calverToDate(version).toLocaleDateString('nl-NL', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export interface ReleaseDay {
  date: string;
  notes: ReleaseNote[];
}

/** One entry per day: the `.N` counter is a release-on-merge artefact, not
 *  something a reader tells apart. Expects the notes newest first. */
export function groupByDate(notes: ReleaseNote[]): ReleaseDay[] {
  const days: ReleaseDay[] = [];
  for (const note of notes) {
    const date = formatReleaseDate(note.version);
    const last = days.at(-1);
    if (last?.date === date) last.notes.push(note);
    else days.push({ date, notes: [note] });
  }
  return days;
}

const HEADING = /^(#{1,6}) /gm;

/** Moves a note's headings so its highest one lands on `top`. */
function shiftHeadings(body: string, top: number): string {
  const levels = [...body.matchAll(HEADING)].map((m) => m[1].length);
  if (levels.length === 0) return body;
  const delta = top - Math.min(...levels);
  return body.replace(HEADING, (_, hashes: string) => `${'#'.repeat(Math.min(6, hashes.length + delta))} `);
}

/** One markdown document: a heading per day at `level`, its notes' headings
 *  one level below, so no level is skipped. */
export function releaseDaysMarkdown(days: ReleaseDay[], level: 2 | 3): string {
  return days
    .map((day) =>
      [`${'#'.repeat(level)} ${day.date}`, ...day.notes.map((n) => shiftHeadings(n.body, level + 1))].join(
        '\n\n',
      ),
    )
    .join('\n\n');
}

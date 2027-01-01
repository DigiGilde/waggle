import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ATTACHMENT_ICON } from '../components/attachments/AttachmentPreview.vue';

import {
  FORMAT_ITEMS,
  HEADING_LEVELS,
  INSERT_ITEMS,
} from '../components/composer/composerCommands';

import {
  ACTION_ICON,
  CHANNEL_KIND_ICON,
  CHANNEL_STATE_ICON,
  OUTBOX_SECTION_ICON,
  OVERVIEW_ICON,
  PANEL_ICON,
  SIDE_PANEL_ICON,
  STAGE_ICON,
  TRACK_ICON,
} from './cardIcons';

/** The toolbar names its icons in object literals and one template expression,
 *  none of which the template scan below can see. */
const TOOLBAR_ICONS = {
  ...Object.fromEntries(FORMAT_ITEMS.map((i) => [i.key, i.icon])),
  ...Object.fromEntries(INSERT_ITEMS.map((i) => [i.key, i.icon])),
  ...Object.fromEntries(HEADING_LEVELS.map((l) => [`kop-${l}`, `heading-${l}`])),
  todo: 'checkbox-list',
  indent: 'indent-increase',
  outdent: 'indent-decrease',
  underline: 'underlined',
  highlight: 'highlighter',
  paragraph: 'paragraph-sign',
  more: 'ellipsis',
};

/**
 * `<nldd-icon>` resolves a name through the registry or the alias table and
 * renders nothing when it hits neither: no warning, no throw, an empty box.
 * The `icon` field is typed `string`, so typecheck cannot see it either, and
 * NLDD retires and renames icons inside 0.8.x patch releases - `media` was a
 * valid name until the media-transport set gained its `media-` prefix.
 *
 * Same reasoning as nlddTokens.test.ts, for the other silent failure mode.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '..');
const ICON_DIR = resolve(
  HERE,
  '../../node_modules/@nldd/design-system/dist/components/content/icon',
);

function knownNames(): Set<string> {
  const registry = readFileSync(join(ICON_DIR, 'icon-registry.js'), 'utf8');
  const aliases = readFileSync(join(ICON_DIR, 'icon-aliases.js'), 'utf8');
  return new Set([
    ...[...registry.matchAll(/\['([a-z0-9-]+)',\s*"<svg/g)].map((m) => m[1]),
    ...[...aliases.matchAll(/'([a-z0-9-]+)':\s*'[a-z0-9-]+'/g)].map((m) => m[1]),
  ]);
}

function vueFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...vueFiles(full));
    else if (full.endsWith('.vue')) out.push(full);
  }
  return out;
}

/** Literal `icon="…"` attributes in templates, nldd-icon's own included.
 *  Bound values (`:icon`) are covered by the icon maps above. */
function literalNamesInTemplates(): { name: string; where: string }[] {
  const found: { name: string; where: string }[] = [];
  for (const file of vueFiles(SRC)) {
    const src = readFileSync(file, 'utf8');
    const where = file.slice(SRC.length + 1);
    // The lookbehind drops `:icon` / `:empty-icon` bindings; their values are
    // expressions, and the maps they read from are asserted above.
    for (const attr of src.matchAll(/(?<=\s)[a-z-]*icon="([^"]+)"/g)) {
      found.push({ name: attr[1], where });
    }
  }
  return found;
}

describe('icon names resolve in the NLDD registry', () => {
  const known = knownNames();

  it('reads a registry and alias table that look sane', () => {
    // Guards the regexes above: a parse that silently yields nothing would
    // make every assertion below vacuous.
    expect(known.size).toBeGreaterThan(300);
    expect(known.has('play')).toBe(true);
    expect(known.has('media')).toBe(false);
  });

  it.each([
    ['STAGE_ICON', STAGE_ICON],
    ['TRACK_ICON', TRACK_ICON],
    ['ACTION_ICON', ACTION_ICON],
    ['OVERVIEW_ICON', OVERVIEW_ICON],
    ['CHANNEL_KIND_ICON', CHANNEL_KIND_ICON],
    ['CHANNEL_STATE_ICON', CHANNEL_STATE_ICON],
    ['OUTBOX_SECTION_ICON', OUTBOX_SECTION_ICON],
    ['PANEL_ICON', PANEL_ICON],
    ['SIDE_PANEL_ICON', SIDE_PANEL_ICON],
    ['ATTACHMENT_ICON', ATTACHMENT_ICON],
    ['TOOLBAR_ICONS', TOOLBAR_ICONS],
  ])('%s maps every concept to a real icon', (label, map) => {
    const dead = Object.entries(map).filter(([, name]) => !known.has(name));
    expect(dead, `${label} has names NLDD does not know`).toEqual([]);
  });

  // nldd-icon took `name` until 0.8.93; a leftover one draws the placeholder
  // circle. The tag may span lines, and attributes never contain `>`.
  it('no nldd-icon still names its icon with `name`', () => {
    const stale = vueFiles(SRC).filter((file) =>
      [...readFileSync(file, 'utf8').matchAll(/<nldd-icon\b[^>]*>/g)].some((tag) =>
        /\s:?name=/.test(tag[0]),
      ),
    );
    expect(stale).toEqual([]);
  });

  it('every literal icon name in a template is a real icon', () => {
    const dead = literalNamesInTemplates().filter(({ name }) => !known.has(name));
    expect(dead).toEqual([]);
  });
});

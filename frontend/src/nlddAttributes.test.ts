import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * NLDD renames and drops attributes inside 0.x patch releases, and a leftover
 * is ignored without a warning: `name` on nldd-icon draws the placeholder, a
 * `variant` on a button falls back to the default style. vue-tsc does not see
 * it either, because an unknown attribute lands in the index signature. This
 * holds every attribute we put on an nldd-* element against the attributes and
 * properties NLDD's own manifest declares for that tag.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = HERE;
const MANIFEST = resolve(HERE, '../node_modules/@nldd/design-system/custom-elements.json');

/** Attributes every element takes, and Vue's own template keys. */
const GLOBAL = new Set([
  'id', 'class', 'style', 'slot', 'role', 'tabindex', 'hidden', 'title', 'lang', 'dir', 'inert',
  'key', 'ref', 'is',
]);

/** Attributes NLDD reads without declaring them on the tag, one line of why each. */
const ALLOWED: Record<string, string> = {
  // nldd-validation-list reads `unmet` off the control it validates (validation-list.js).
  'nldd-text-field unmet': 'read by nldd-validation-list',
  'nldd-password-field unmet': 'read by nldd-validation-list',
  'nldd-file-field unmet': 'read by nldd-validation-list',
  'nldd-date-field unmet': 'read by nldd-validation-list',
  'nldd-time-field unmet': 'read by nldd-validation-list',
  // Declared on the row, which looks for it on its cells (list-item.js).
  'nldd-cell divider-start': 'read by nldd-list-item',
  'nldd-icon-cell divider-start': 'read by nldd-list-item',
  'nldd-spacer-cell divider-start': 'read by nldd-list-item',
  // Looked for on its panes, to tell which one shows when only one fits (navigation-split-view.js).
  'nldd-page empty': 'read by nldd-navigation-split-view',
};

interface Manifest {
  modules: { declarations?: { tagName?: string; attributes?: { name: string }[]; members?: { name: string; kind: string }[] }[] }[];
}

const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function declared(): Map<string, Set<string>> {
  const tags = new Map<string, Set<string>>();
  for (const mod of (JSON.parse(readFileSync(MANIFEST, 'utf8')) as Manifest).modules) {
    for (const d of mod.declarations ?? []) {
      if (!d.tagName) continue;
      const names = new Set<string>();
      for (const a of d.attributes ?? []) names.add(a.name);
      // Vue sets a property when the element defines one, so a field counts too.
      for (const m of d.members ?? []) if (m.kind === 'field') names.add(kebab(m.name));
      tags.set(d.tagName, names);
    }
  }
  return tags;
}

function filesUnder(dir: string, keep: (file: string) => boolean): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full, keep));
    else if (keep(full)) out.push(full);
  }
  return out;
}

const HTML_COMMENT = /<!--[\s\S]*?-->/g;
// An opening tag; quoted values may hold `>` (a `=>` in a handler), so they are skipped whole.
const OPEN_TAG = /<(nldd-[a-z0-9-]+)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const ATTR = /([:@#]?[A-Za-z_][\w.:-]*)(?:\s*=\s*(?:"[^"]*"|'[^']*'))?/g;

/** `[tag, attribute]` for every static or bound attribute on an nldd-* tag in a template. */
export function attributesInTemplate(source: string): [string, string][] {
  const out: [string, string][] = [];
  for (const tag of source.replace(HTML_COMMENT, '').matchAll(OPEN_TAG)) {
    for (const attr of tag[2].matchAll(ATTR)) {
      let name = attr[1];
      if (name.startsWith('@') || name.startsWith('#') || name.startsWith('v-on:')) continue;
      if (name.startsWith('v-') && !name.startsWith('v-bind:')) continue;
      name = name.replace(/^(?::|v-bind:)/, '').split('.')[0];
      if (!name || name.startsWith('data-') || name.startsWith('aria-')) continue;
      out.push([tag[1], kebab(name)]);
    }
  }
  return out;
}

/** `setAttribute` on an element this file made with `document.createElement('nldd-x')`. */
export function attributesSetInScript(source: string): [string, string][] {
  const out: [string, string][] = [];
  for (const made of source.matchAll(/(\w+)\s*=\s*document\.createElement\(\s*['"](nldd-[a-z0-9-]+)['"]/g)) {
    const set = new RegExp(`\\b${made[1]}\\.setAttribute\\(\\s*['"]([a-z0-9-]+)['"]`, 'g');
    for (const call of source.matchAll(set)) {
      if (!call[1].startsWith('data-') && !call[1].startsWith('aria-')) out.push([made[2], call[1]]);
    }
  }
  return out;
}

describe('attributes on NLDD elements', () => {
  const known = declared();

  it('reads the manifest and the templates', () => {
    expect(known.size).toBeGreaterThan(100);
    expect(known.get('nldd-icon')?.has('icon')).toBe(true);
  });

  it('parses static, bound and camelCased attributes, and skips the rest', () => {
    const probe = `<!-- <nldd-icon name="x"> -->
      <nldd-button appearance="primary" :accessibleLabel="a" v-bind:size="s" @click="go(() => 1 > 0)"
        v-if="ok" data-test="t" aria-hidden="true" :class="c" />`;
    expect(attributesInTemplate(probe)).toEqual([
      ['nldd-button', 'appearance'],
      ['nldd-button', 'accessible-label'],
      ['nldd-button', 'size'],
      ['nldd-button', 'class'],
    ]);
    expect(
      attributesSetInScript(`const b = document.createElement('nldd-button'); b.setAttribute('variant', 'x');`),
    ).toEqual([['nldd-button', 'variant']]);
  });

  it('puts no attribute on an nldd-* element that NLDD does not declare', () => {
    const unknown: string[] = [];
    const check = (where: string, pairs: [string, string][]) => {
      for (const [tag, attr] of pairs) {
        if (GLOBAL.has(attr) || ALLOWED[`${tag} ${attr}`]) continue;
        const names = known.get(tag);
        if (!names) unknown.push(`${where}: <${tag}> is not an NLDD element`);
        else if (!names.has(attr)) unknown.push(`${where}: ${attr} on <${tag}>`);
      }
    };
    for (const file of filesUnder(SRC, (f) => f.endsWith('.vue'))) {
      check(file.slice(SRC.length + 1), attributesInTemplate(readFileSync(file, 'utf8')));
    }
    for (const file of filesUnder(SRC, (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
      check(file.slice(SRC.length + 1), attributesSetInScript(readFileSync(file, 'utf8')));
    }
    expect(unknown).toEqual([]);
  });

  it('allows nothing NLDD has since declared', () => {
    const stale = Object.keys(ALLOWED).filter((key) => {
      const [tag, attr] = key.split(' ');
      return known.get(tag)?.has(attr);
    });
    expect(stale).toEqual([]);
  });
});

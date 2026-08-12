import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * `main.ts` registers NLDD's custom elements a la carte, one subpath per
 * component, instead of importing the `@nldd/design-system` barrel. The barrel
 * is a single pre-bundled chunk of every component: it cannot be tree-shaken,
 * and a per-component module loaded beside it re-registers the same tag
 * (`NotSupportedError: the name "nldd-icon" has already been used`).
 *
 * The price is that a forgotten subpath is silent - an unregistered custom
 * element renders as an empty inline box, no warning anywhere. This test is the
 * warning.
 *
 * Both sides are read from the tree rather than from a list kept by hand: the
 * tags from our own templates, and the tags a subpath defines from the
 * package's dist files. A subpath is not one tag - `./menu` defines
 * `nldd-menu`, `nldd-menu-item` and `nldd-menu-divider`.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = HERE;
const MAIN = join(HERE, 'main.ts');
const PKG = resolve(HERE, '../node_modules/@nldd/design-system');

const TAG_IN_TEMPLATE = /<(nldd-[a-z0-9-]+)/g;
const TAG_CREATED = /createElement\(\s*['"`](nldd-[a-z0-9-]+)['"`]/g;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
/** `import '@nldd/design-system/menu'` and `import { X } from '@nldd/design-system/menu'`. */
const NLDD_IMPORT = /['"]@nldd\/design-system(\/[a-z0-9/-]+)?['"]/g;
// Most components register through Lit's `customElement('nldd-x')` decorator,
// a few through a plain `customElements.define('nldd-x', …)`.
const TAG_DEFINITION = /\bcustomElement(?:s\.define)?\(\s*['"](nldd-[a-z0-9-]+)['"]/g;

function filesUnder(dir: string, keep: (file: string) => boolean): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full, keep));
    else if (keep(full)) out.push(full);
  }
  return out;
}

/** Tags an SFC renders. Comments are stripped: a tag named in prose is not mounted. */
export function tagsInTemplate(source: string): string[] {
  const rendered = source.replace(HTML_COMMENT, '');
  return [...new Set([...rendered.matchAll(TAG_IN_TEMPLATE)].map((m) => m[1]))].sort();
}

function tagsUsedInSrc(): Set<string> {
  const tags = new Set<string>();
  for (const file of filesUnder(SRC, (f) => f.endsWith('.vue'))) {
    for (const tag of tagsInTemplate(readFileSync(file, 'utf8'))) tags.add(tag);
  }
  // Elements built in script rather than in a template. Tests are excluded:
  // they stub their own elements and ship nothing.
  for (const file of filesUnder(SRC, (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
    for (const match of readFileSync(file, 'utf8').matchAll(TAG_CREATED)) tags.add(match[1]);
  }
  return tags;
}

/** Every `@nldd/design-system/...` module a file imports; `''` for the barrel. */
function nlddImportsIn(file: string): string[] {
  const found = [...readFileSync(file, 'utf8').matchAll(NLDD_IMPORT)].map((m) => (m[1] ?? '').replace(/^\//, ''));
  return [...new Set(found)].filter((sub) => !sub.startsWith('styles')).sort();
}

const PKG_EXPORTS = (
  JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')) as {
    exports: Record<string, string | { default?: string }>;
  }
).exports;

function exportTarget(subpath: string): string | undefined {
  const entry = PKG_EXPORTS[`./${subpath}`];
  const target = typeof entry === 'string' ? entry : entry?.default;
  return target?.endsWith('.js') ? join(PKG, target) : undefined;
}

/**
 * Tags the subpath's own module registers. Deliberately not transitive: a
 * component module also pulls in the ones it renders internally (`./icon-button`
 * brings `nldd-icon` and `nldd-tooltip`), and leaning on that would let a tag we
 * render ourselves stop being registered the day NLDD reshuffles an internal
 * import. Import the module that owns the tag.
 */
export function tagsFromSubpath(subpath: string): string[] {
  const target = exportTarget(subpath);
  if (!target) return [];
  const source = readFileSync(target, 'utf8');
  return [...new Set([...source.matchAll(TAG_DEFINITION)].map((m) => m[1]))].sort();
}

describe('NLDD a-la-carte imports', () => {
  const used = tagsUsedInSrc();
  const mainSubpaths = nlddImportsIn(MAIN);
  // Registration may also live next to the component that needs it - the
  // markdown editor subclasses NLDDTextEditor and imports ./text-editor itself.
  const allSubpaths = new Set(filesUnder(SRC, (f) => /\.(ts|vue)$/.test(f)).flatMap(nlddImportsIn));
  const provided = new Set([...allSubpaths].flatMap(tagsFromSubpath));

  it('reads both sides', () => {
    // Guards against a green result that only means the check read nothing.
    expect(used.size).toBeGreaterThan(25);
    expect(mainSubpaths.length).toBeGreaterThan(25);
    expect(provided.size).toBeGreaterThan(25);
  });

  it('reads a tag from a template and not one from a comment', () => {
    const probe = `<!-- built on <nldd-ghost>, replaced by <nldd-other> -->
      <template><nldd-card><nldd-title :size="4" /></nldd-card></template>`;
    expect(tagsInTemplate(probe)).toEqual(['nldd-card', 'nldd-title']);
  });

  it('resolves a subpath to every tag its module defines', () => {
    // There is no ./menu-item: one module, four tags. If this stops holding,
    // the checks below are measuring something else.
    expect(tagsFromSubpath('menu')).toEqual([
      'nldd-menu',
      'nldd-menu-divider',
      'nldd-menu-group',
      'nldd-menu-item',
    ]);
    expect(tagsFromSubpath('icon')).toEqual(['nldd-icon']);
    expect(tagsFromSubpath('not-a-component')).toEqual([]);
  });

  it('imports a module for every nldd-* tag we use', () => {
    expect([...used].filter((tag) => !provided.has(tag)).sort()).toEqual([]);
  });

  it('imports nothing in main.ts we never render', () => {
    // Not cosmetic: ./text-editor alone is ~590 kB of CodeMirror.
    const dead = mainSubpaths.filter((sub) => !tagsFromSubpath(sub).some((tag) => used.has(tag)));
    expect(dead).toEqual([]);
  });

  it('never imports the barrel', () => {
    // An empty subpath is the bare package specifier: every component in one
    // chunk, and a second definition of every tag a subpath import registers.
    const barrel = filesUnder(SRC, (f) => /\.(ts|vue)$/.test(f)).filter((f) => nlddImportsIn(f).includes(''));
    expect(barrel.map((f) => f.slice(SRC.length + 1))).toEqual([]);
  });
});

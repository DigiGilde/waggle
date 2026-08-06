import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * `reset.css` sets `* { margin: 0; padding: 0 }`, and `*` matches the host of a
 * custom element. Per CSS Scoping a declaration from the outer document beats
 * one from a shadow root regardless of specificity, so a component that puts
 * its box on `:host` loses that box here. It loses it silently: the component
 * still lays out as if the padding were there.
 *
 * Measured in the running app on 0.8.78: a probe element carrying
 * `:host { padding: 12px }` computes to `0px`, while the same declaration on an
 * element inside its shadow root survives. So the hazard is unchanged - what
 * changed is NLDD, which has moved every affected box into a shadow wrapper
 * (`.menu__main`, `.banner`, `.switch__track`) or shielded it with
 * `!important`. Nothing is broken today. This test is what notices when a
 * future release puts one back.
 *
 * Scope is the components we actually use, read from our own templates, because
 * a component we never mount cannot break our layout.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '..');
const COMPONENTS = resolve(HERE, '../../node_modules/@nldd/design-system/dist/components');

/** `:host`, `:host([x])`, `:host(:state)` - but not `:host .child` or `:host(...) .child`. */
const HOST_ONLY = /^:host(\((?:[^()]|\([^()]*\))*\))?$/;
const BLOCK = /([^{}]*)\{([^{}]*)\}/g;
const BOX_DECL = /^(margin|padding)(-[a-z]+)?\s*:/;
const TAG_IN_TEMPLATE = /<(nldd-[a-z0-9-]+)/g;
// Most components register through Lit's `customElement('nldd-x')` decorator,
// a few through a plain `customElements.define('nldd-x', …)`.
const TAG_DEFINITION = /\bcustomElement(?:s\.define)?\(\s*'(nldd-[a-z0-9-]+)'/g;

function filesUnder(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full, exts));
    else if (exts.some((ext) => full.endsWith(ext))) out.push(full);
  }
  return out;
}

function tagsUsedInSrc(): Set<string> {
  const tags = new Set<string>();
  for (const file of filesUnder(SRC, ['.vue'])) {
    for (const match of readFileSync(file, 'utf8').matchAll(TAG_IN_TEMPLATE)) tags.add(match[1]);
  }
  return tags;
}

interface HostBox {
  file: string;
  selector: string;
  declaration: string;
}

/**
 * Box declarations on the host itself, minus the ones carrying `!important` -
 * those beat the outer reset and are how NLDD shields a host box on purpose.
 */
function unshieldedHostBoxes(source: string, file: string): HostBox[] {
  const found: HostBox[] = [];
  for (const block of source.matchAll(BLOCK)) {
    const selectors = block[1].split(',').map((part) => part.trim().replace(/^[\s\S]*?(?=:host)/, ''));
    if (!selectors.some((selector) => HOST_ONLY.test(selector))) continue;
    // Split on `;`, not on newlines: `:host { display: block; padding: 12px }`
    // is one line and its padding still counts.
    for (const decl of block[2].split(';').map((part) => part.trim())) {
      if (BOX_DECL.test(decl) && !decl.includes('!important')) {
        found.push({ file, selector: selectors.find((s) => HOST_ONLY.test(s)) ?? ':host', declaration: decl });
      }
    }
  }
  return found;
}

/** Every `nldd-*` tag defined in a component directory, so a shared styles file
 *  is judged against the whole family it dresses (menu, menu-item, menu-group). */
function tagsDefinedIn(dir: string): Set<string> {
  const tags = new Set<string>();
  for (const file of filesUnder(dir, ['.js'])) {
    if (file.endsWith('.styles.js') || file.endsWith('.template.js')) continue;
    for (const match of readFileSync(file, 'utf8').matchAll(TAG_DEFINITION)) tags.add(match[1]);
  }
  return tags;
}

describe('NLDD components under our universal reset', () => {
  const used = tagsUsedInSrc();
  const styleFiles = filesUnder(COMPONENTS, ['.styles.js']);

  const offenders: HostBox[] = [];
  const covered = new Set<string>();
  for (const file of styleFiles) {
    const tags = tagsDefinedIn(dirname(file));
    const ours = [...tags].filter((tag) => used.has(tag));
    if (ours.length === 0) continue;
    ours.forEach((tag) => covered.add(tag));
    const rel = file.slice(COMPONENTS.length + 1);
    offenders.push(...unshieldedHostBoxes(readFileSync(file, 'utf8'), `${ours.join('/')} (${rel})`));
  }

  it('reads both sides', () => {
    // Guards against a green result that only means the check found nothing to read.
    expect(styleFiles.length).toBeGreaterThan(50);
    expect(used.size).toBeGreaterThan(10);
    // 33 today. A floor well under that still catches the failure mode this
    // guards: a tag-detection change that quietly resolves almost nothing.
    expect(covered.size).toBeGreaterThan(25);
  });

  it('detects a host box when there is one', () => {
    // The assertion below is reassuring only if it can fail. Prove it here.
    const probe = `:host { display: block; padding: 12px; }
      :host([variant="x"]) { margin-block: 4px; }
      :host { padding-block: 8px !important; }
      :host .inner { padding: 16px; }`;
    expect(unshieldedHostBoxes(probe, 'probe').map((hit) => hit.declaration)).toEqual([
      'padding: 12px',
      'margin-block: 4px',
    ]);
  });

  it('puts no box on a host our reset then zeroes', () => {
    const report = offenders.map((hit) => `${hit.file}: ${hit.selector} { ${hit.declaration} }`);
    expect(report).toEqual([]);
  });
});

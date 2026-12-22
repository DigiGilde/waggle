import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * A `var(--x)` pointing at a custom property nobody defines is invalid at
 * computed-value time: the whole declaration is dropped, silently. Nothing else
 * in this repo can see that - typecheck, eslint, vitest and the e2e suite all
 * stay green while the page renders wrong. NLDD retires tokens inside 0.8.x
 * patch releases, so the names we read are a moving target.
 *
 * A reference WITH a fallback still renders, so it is reported but not fatal.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '..');
const NLDD = resolve(HERE, '../../node_modules/@nldd/design-system/dist');

const DEFINITION = /(--[a-zA-Z0-9_-]+)\s*:/g;
// Captures the trailing comma so a reference with a fallback can be told apart.
const REFERENCE = /var\(\s*(--[a-zA-Z0-9_-]+)\s*(,)?/g;

function filesUnder(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full, exts));
    else if (exts.some((ext) => full.endsWith(ext))) out.push(full);
  }
  return out;
}

function definedIn(dir: string, exts: string[]): Set<string> {
  const names = new Set<string>();
  for (const file of filesUnder(dir, exts)) {
    for (const match of readFileSync(file, 'utf8').matchAll(DEFINITION)) names.add(match[1]);
  }
  return names;
}

interface Reference {
  token: string;
  site: string;
  hasFallback: boolean;
}

function referencesInSrc(): Reference[] {
  const refs: Reference[] = [];
  for (const file of filesUnder(SRC, ['.css', '.vue', '.ts'])) {
    if (file.endsWith('.test.ts')) continue;
    const rel = file.slice(SRC.length + 1);
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        for (const match of line.matchAll(REFERENCE)) {
          refs.push({ token: match[1], site: `src/${rel}:${index + 1}`, hasFallback: Boolean(match[2]) });
        }
      });
  }
  return refs;
}

describe('CSS custom properties', () => {
  // Waggle defines its own tokens in src too, so both sides count as a definition.
  const defined = new Set([...definedIn(NLDD, ['.css', '.js']), ...definedIn(SRC, ['.css', '.vue', '.ts'])]);
  const references = referencesInSrc();

  it('finds the design system on disk', () => {
    // Guards against the check passing because it read nothing at all.
    expect(defined.size).toBeGreaterThan(500);
    expect(references.length).toBeGreaterThan(100);
  });

  it('every var() without a fallback resolves to a defined property', () => {
    const dangling = references.filter((ref) => !ref.hasFallback && !defined.has(ref.token));
    const report = dangling.map((ref) => `${ref.token} at ${ref.site}`);
    expect(report).toEqual([]);
  });

  /**
   * The other direction: a property we SET on an NLDD element (a private
   * `--_*` token, or a public one we override) is inert once NLDD stops
   * defining it, and nothing renders differently enough to notice. 0.8.96
   * renamed every private token and dropped `--components-*`, which left the
   * card lift, the folded thread box and the avatar colours doing nothing.
   */
  it('every NLDD property we set is one NLDD still defines', () => {
    const nldd = definedIn(NLDD, ['.css', '.js']);
    const ours = /(?<![\w-])(--(?:_|components-|semantics-|primitives-|context-)[a-zA-Z0-9_-]*)\s*:/g;
    const inert: string[] = [];
    const set = new Set<string>();
    for (const file of filesUnder(SRC, ['.css', '.vue'])) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          for (const match of line.matchAll(ours)) {
            set.add(match[1]);
            if (!nldd.has(match[1])) inert.push(`${match[1]} at src/${file.slice(SRC.length + 1)}:${index + 1}`);
          }
        });
    }
    // The private overrides we rely on; if the scan stops seeing them, it checks nothing.
    expect([...set]).toEqual(
      expect.arrayContaining(['--_avatar-background-color', '--_avatar-content-color', '--_box-background-color', '--_box-highlight-border-width']),
    );
    expect(inert).toEqual([]);
  });
});

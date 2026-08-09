import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Vue writes `setAttribute(key, "false")` for a false binding on an element
 * that has not upgraded yet, and NLDD reads these with `hasAttribute()`, for
 * which the string "false" is true. On `invalid` that makes nldd-form-field
 * reveal its error text permanently - no warning, nothing for typecheck to
 * catch, and `attributes('invalid')` in a unit test says "false" either way.
 *
 * Same reasoning as nlddTokens.test.ts and iconNames.test.ts, for a third
 * silent failure mode. Bind `cond || undefined`: Vue removes the attribute,
 * and coerces it to false on the property once the element is upgraded.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '..');

// The attributes NLDD reads with hasAttribute() rather than as a property.
const GUARDED = ['invalid', 'valid'];
const BINDING = new RegExp(`:(?:${GUARDED.join('|')})="([^"]*)"`, 'g');

function vueFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return vueFiles(full);
    return entry.name.endsWith('.vue') ? [full] : [];
  });
}

/**
 * A binding is guarded inline, or it names a const in the same file whose
 * initialiser carries the guard - `const tokenInvalid = computed(() => … ||
 * undefined)`. Anything else can reach the DOM as the string "false".
 */
function unguardedBindings(source: string): string[] {
  const guarded = (expr: string): boolean => {
    if (expr.trim().endsWith('|| undefined')) return true;
    if (!/^[A-Za-z_$][\w$]*$/.test(expr.trim())) return false;
    const decl = new RegExp(`const\\s+${expr.trim()}\\s*=([^;]*);`).exec(source);
    return decl ? decl[1].includes('|| undefined') : false;
  };
  return [...source.matchAll(BINDING)].map((m) => m[1]).filter((expr) => !guarded(expr));
}

describe('boolean bindings on nldd-* elements', () => {
  // The check only reassures if it can fail: prove the finder on input that
  // should match, and on input that should not.
  it('detects an unguarded binding', () => {
    expect(unguardedBindings('<nldd-text-field :invalid="hasError" />')).toEqual(['hasError']);
    expect(unguardedBindings('<nldd-text-field :invalid="hasError || undefined" />')).toEqual([]);
    // Guarded one level up, in a const the template merely names.
    expect(
      unguardedBindings(
        'const bad = computed(() => x === 1);\n<nldd-text-field :invalid="bad" />',
      ),
    ).toEqual(['bad']);
    expect(
      unguardedBindings(
        'const ok = computed(() => x === 1 || undefined);\n<nldd-text-field :invalid="ok" />',
      ),
    ).toEqual([]);
  });

  it('are guarded with `|| undefined` everywhere', () => {
    const offenders = vueFiles(SRC).flatMap((file) => {
      const found = unguardedBindings(readFileSync(file, 'utf8'));
      return found.map((expr) => `${file.slice(SRC.length + 1)}: :invalid="${expr}"`);
    });
    expect(offenders).toEqual([]);
  });
});

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The SPA runs under two different policies: the backend stamps `CSP`
 * (middleware.py) in dev and preview, nginx stamps this one in production.
 * The backend's is the looser of the two, so a directive missing there falls
 * back to `default-src 'self'` and the feature works locally while production
 * blocks it. `media-src 'none'` broke the video lightbox exactly that way.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const CONF = resolve(HERE, '../../containers/frontend/default.conf');

function policies(): string[] {
  const conf = readFileSync(CONF, 'utf-8');
  return [...conf.matchAll(/add_header\s+Content-Security-Policy\s+"([^"]+)"/g)].map((m) => m[1]);
}

function directive(policy: string, name: string): string[] {
  const found = policy
    .split(';')
    .map((part) => part.trim())
    .find((part) => part === name || part.startsWith(`${name} `));
  return found ? found.split(/\s+/).slice(1) : [];
}

describe('production CSP (containers/frontend/default.conf)', () => {
  const found = policies();

  it('is stamped on every location block', () => {
    expect(found.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps every location block on the same policy', () => {
    expect(new Set(found).size).toBe(1);
  });

  // Each entry is a browser-enforced precondition for a shipped feature.
  const required: [string, string, string][] = [
    ['media-src', "'self'", 'the video lightbox plays /api/mm/file/<id>'],
    ['frame-src', "'self'", 'the HTML attachment preview loads in a sandboxed iframe'],
    ['frame-src', 'blob:', 'the office-document preview frames the converted PDF as a blob'],
    ['img-src', "'self'", 'attachment thumbnails and avatars come from the byte proxy'],
    ['connect-src', "'self'", 'every API call is same-origin fetch'],
  ];

  for (const [name, source, why] of required) {
    it(`allows ${source} in ${name} - ${why}`, () => {
      for (const policy of found) {
        expect(directive(policy, name)).toContain(source);
      }
    });
  }
});

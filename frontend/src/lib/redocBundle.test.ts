import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The vendored ReDoc bundle must stay byte-for-byte upstream.
 *
 * It is a third-party build artifact that several pre-commit hooks and eslint
 * are told to skip; this is the check that notices when something rewrote it
 * anyway, or when a download came in truncated. Version and hash are also
 * recorded in frontend/README.md - update both together.
 */
const REDOC_VERSION = '2.5.0';
const REDOC_SRI = 'sha384-4vOjrBu7SuDWXcAw1qFznVLA/sKL+0l4nn+J1HY8w7cpa6twQEYuh4b0Cwuo7CyX';

describe('vendored ReDoc bundle', () => {
  const bundle = readFileSync(
    path.resolve(__dirname, '../../public/redoc.standalone.js'),
  );

  it('matches the pinned subresource-integrity hash', () => {
    const digest = createHash('sha384').update(bundle).digest('base64');
    expect(`sha384-${digest}`).toBe(REDOC_SRI);
  });

  it('is the pinned version', () => {
    const license = readFileSync(
      path.resolve(__dirname, '../../public/redoc.standalone.js.LICENSE.txt'),
      'utf8',
    );
    expect(license).toContain(`Version: "${REDOC_VERSION}"`);
  });
});

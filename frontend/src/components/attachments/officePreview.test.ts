import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { MAX_PREVIEW_SOURCE_BYTES, TOO_LARGE_FAILURE, previewFailure } from './officePreview';
import { ApiError } from '../../api/client';

// The frontend says some things before or without a problem response, so it
// keeps its own copy of these; this holds it to the backend's.
const BACKEND = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../../backend/waggle/services/document_preview.py',
  ),
  'utf-8',
);

function backendMessage(code: string): string {
  const entry = new RegExp(`"${code}":\\s*(\\(\\s*(?:"[^"]*"\\s*)+\\)|"[^"]*")`).exec(BACKEND);
  expect(entry, `MESSAGES["${code}"] in document_preview.py`).not.toBeNull();
  return [...entry![1].matchAll(/"([^"]*)"/g)].map((m) => m[1]).join('');
}

describe('officePreview agrees with the backend', () => {
  it('on the size cap', () => {
    const cap = /^MAX_SOURCE_BYTES = ([\d\s*]+)$/m.exec(BACKEND);
    expect(cap, 'MAX_SOURCE_BYTES in document_preview.py').not.toBeNull();
    const bytes = cap![1].split('*').reduce((n, f) => n * Number(f.trim()), 1);
    expect(MAX_PREVIEW_SOURCE_BYTES).toBe(bytes);
  });

  it('on the too-large sentence', () => {
    expect(TOO_LARGE_FAILURE.message).toBe(backendMessage('too-large'));
  });

  it('on the rate-limited sentence slowapi has no detail for', () => {
    const failure = previewFailure(new ApiError(429, { error: 'Rate limit exceeded' }, '429'));
    expect(failure).toEqual({ message: backendMessage('rate-limited'), retryable: true });
  });
});

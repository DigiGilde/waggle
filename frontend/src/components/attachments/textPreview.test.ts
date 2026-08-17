import { describe, expect, it } from 'vitest';

import type { CardAttachment } from '../../types/api';

import {
  MAX_AUTO_PREVIEW_BYTES,
  MAX_RENDER_BYTES,
  codeViewerLanguage,
  isPartialResponse,
  needsSizeConfirm,
  textPreviewKind,
  truncateForPreview,
} from './textPreview';

function att(over: Partial<CardAttachment>): CardAttachment {
  return { id: 'f'.repeat(26), name: '', mime_type: '', kind: 'other', ...over } as CardAttachment;
}

describe('textPreviewKind', () => {
  it('reads markdown from the extension', () => {
    expect(textPreviewKind(att({ name: 'notulen.md' }))).toBe('markdown');
    expect(textPreviewKind(att({ name: 'README.MARKDOWN' }))).toBe('markdown');
  });

  it('reads markdown from the mime type when the name has no extension', () => {
    expect(textPreviewKind(att({ name: 'notulen', mime_type: 'text/markdown' }))).toBe('markdown');
  });

  it('treats code and data files as plain text', () => {
    for (const name of ['log.txt', 'export.csv', 'config.yaml', 'data.json', 'query.sql']) {
      expect(textPreviewKind(att({ name })), name).toBe('text');
    }
  });

  // Mattermost hands us octet-stream for plenty of text files, which is why the
  // extension is checked at all.
  it('previews a known extension even when the mime type is binary', () => {
    expect(textPreviewKind(att({ name: 'deploy.sh', mime_type: 'application/octet-stream' }))).toBe(
      'text',
    );
  });

  it('previews any text/* mime type it has no extension for', () => {
    expect(textPreviewKind(att({ name: 'notes.wat', mime_type: 'text/plain' }))).toBe('text');
  });

  it('leaves HTML to the sandboxed HTML preview', () => {
    expect(textPreviewKind(att({ name: 'rapport.html', mime_type: 'text/html' }))).toBeNull();
    expect(textPreviewKind(att({ name: 'rapport.htm' }))).toBeNull();
  });

  it('is not a text preview for binaries', () => {
    expect(textPreviewKind(att({ name: 'schema.png', mime_type: 'image/png' }))).toBeNull();
    expect(textPreviewKind(att({ name: 'notitie.pdf', mime_type: 'application/pdf' }))).toBeNull();
    expect(textPreviewKind(att({ name: 'archief.zip' }))).toBeNull();
  });

  // Size does not change the kind: a text card promises the same thing at every
  // size, and the preview itself asks before loading a big one.
  it('is a text preview at any size', () => {
    expect(textPreviewKind(att({ name: 'huge.log', size: 40_000_000 }))).toBe('text');
    expect(textPreviewKind(att({ name: 'x.md', size: null }))).toBe('markdown');
  });
});

describe('needsSizeConfirm', () => {
  it('asks first above the auto-preview threshold', () => {
    expect(needsSizeConfirm(att({ name: 'a.log', size: MAX_AUTO_PREVIEW_BYTES + 1 }))).toBe(true);
    expect(needsSizeConfirm(att({ name: 'a.log', size: MAX_AUTO_PREVIEW_BYTES }))).toBe(false);
  });

  it('does not ask when Mattermost reports no size', () => {
    expect(needsSizeConfirm(att({ name: 'a.log' }))).toBe(false);
    expect(needsSizeConfirm(att({ name: 'a.log', size: null }))).toBe(false);
  });
});

describe('codeViewerLanguage', () => {
  it('maps an extension to a grammar nldd-code-viewer supports', () => {
    expect(codeViewerLanguage(att({ name: 'notulen.md' }))).toBe('markdown');
    expect(codeViewerLanguage(att({ name: 'compose.yml' }))).toBe('yaml');
    expect(codeViewerLanguage(att({ name: 'main.py' }))).toBe('python');
  });

  it('is empty for text with no grammar, which disables highlighting', () => {
    expect(codeViewerLanguage(att({ name: 'export.csv' }))).toBe('');
    expect(codeViewerLanguage(att({ name: 'notes', mime_type: 'text/plain' }))).toBe('');
  });
});

describe('truncateForPreview', () => {
  it('leaves a normal file alone', () => {
    expect(truncateForPreview('kort', MAX_AUTO_PREVIEW_BYTES)).toEqual({
      text: 'kort',
      truncated: false,
    });
  });

  // Mattermost may report no size at all, so the fetched content is capped too.
  it('caps content that arrived bigger than its limit', () => {
    const big = 'a'.repeat(MAX_AUTO_PREVIEW_BYTES + 10);
    const out = truncateForPreview(big, MAX_AUTO_PREVIEW_BYTES);
    expect(out.truncated).toBe(true);
    expect(out.text).toHaveLength(MAX_AUTO_PREVIEW_BYTES);
  });

  it('reads a partial response off Content-Range', () => {
    expect(isPartialResponse('bytes 0-5242879/48000000')).toBe(true);
    expect(isPartialResponse('bytes 0-5242879/5242880')).toBe(false);
    expect(isPartialResponse(null)).toBe(false);
    expect(isPartialResponse('bytes */48000000')).toBe(false);
  });

  it('has a higher ceiling once the user asked for it anyway', () => {
    const big = 'a'.repeat(MAX_AUTO_PREVIEW_BYTES + 10);
    expect(truncateForPreview(big, MAX_RENDER_BYTES).truncated).toBe(false);
    expect(MAX_RENDER_BYTES).toBeGreaterThan(MAX_AUTO_PREVIEW_BYTES);
  });
});

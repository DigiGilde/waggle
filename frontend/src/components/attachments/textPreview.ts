/**
 * Which attachments open in the text preview, and how their source is coloured.
 *
 * Mattermost reports `application/octet-stream` for a lot of text (a .md from
 * the desktop app among them), so the extension decides first and the mime type
 * is the fallback.
 */
import type { CardAttachment } from '../../types/api';

export type TextPreviewKind = 'markdown' | 'text';

/**
 * Extension -> the `language` for `<nldd-code-viewer>`. Only the grammars it
 * ships are valid values; an unsupported name silently disables highlighting,
 * so an empty string says "plain" on purpose.
 */
const TEXT_EXTENSIONS: Record<string, string> = {
  md: 'markdown',
  markdown: 'markdown',
  txt: '',
  text: '',
  log: '',
  csv: '',
  tsv: '',
  json: 'json',
  jsonl: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  xml: 'xml',
  toml: 'toml',
  ini: '',
  conf: '',
  env: '',
  diff: '',
  patch: '',
  sql: 'sql',
  css: 'css',
  py: 'python',
  rs: 'rust',
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  feature: 'gherkin',
};

/** Above this the preview asks before loading: the whole file lands in the DOM.
 *  Binary multiples, so formatFileSize prints them as a round "1.0 MB" / "5.0 MB"
 *  in the text the user reads. */
export const MAX_AUTO_PREVIEW_BYTES = 1024 * 1024;

/** Hard ceiling, even after the user asked for it anyway. Mattermost accepts
 *  files up to 100 MB by default, and rendering one would hang the tab. Also the
 *  `Range` the fetch asks for, so a big file is never transferred whole. */
export const MAX_RENDER_BYTES = 5 * 1024 * 1024;

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function mimeOf(att: CardAttachment): string {
  return (att.mime_type || '').toLowerCase().split(';')[0].trim();
}

function isHtml(att: CardAttachment): boolean {
  return mimeOf(att) === 'text/html' || /\.html?$/i.test(att.name || '');
}

export function textPreviewKind(att: CardAttachment): TextPreviewKind | null {
  if (isHtml(att)) return null;

  const mime = mimeOf(att);
  const ext = extensionOf(att.name || '');
  const known = Object.hasOwn(TEXT_EXTENSIONS, ext);

  if (known) return TEXT_EXTENSIONS[ext] === 'markdown' ? 'markdown' : 'text';
  if (mime === 'text/markdown') return 'markdown';
  if (mime.startsWith('text/')) return 'text';
  return null;
}

export function codeViewerLanguage(att: CardAttachment): string {
  return TEXT_EXTENSIONS[extensionOf(att.name || '')] ?? '';
}

/** Whether the preview asks before loading. False on a missing size: nothing to
 *  warn about yet, and `truncateForPreview` still guards the render. */
export function needsSizeConfirm(att: CardAttachment): boolean {
  return (att.size ?? 0) > MAX_AUTO_PREVIEW_BYTES;
}

export function truncateForPreview(
  text: string,
  limit: number,
): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  return { text: text.slice(0, limit), truncated: true };
}

/**
 * Whether a `Content-Range` says the response is only part of the file.
 *
 * `bytes 0-5242879/48000000` -> true. Absent or unparseable -> false; the
 * length check in `truncateForPreview` is the fallback, and a server that
 * ignores the Range answers 200 with everything anyway.
 */
export function isPartialResponse(contentRange: string | null): boolean {
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec((contentRange ?? '').trim());
  if (!m) return false;
  return Number(m[3]) > Number(m[2]) + 1;
}

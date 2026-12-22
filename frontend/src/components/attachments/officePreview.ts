/**
 * Office attachments: the backend converts Word, ODF and PowerPoint to PDF. The
 * extension decides, since Mattermost often reports application/octet-stream.
 * Spreadsheets get an icon and label but download.
 */
import { ApiError } from '../../api/client';
import { isMattermostTokenInvalid } from '../../lib/pdfPreviewCache';
import type { CardAttachment } from '../../types/api';

export type OfficePreviewKind = 'document' | 'spreadsheet' | 'presentation';

const OFFICE_EXTENSIONS: Record<string, OfficePreviewKind> = {
  doc: 'document',
  docx: 'document',
  odt: 'document',
  rtf: 'document',
  xls: 'spreadsheet',
  xlsx: 'spreadsheet',
  ods: 'spreadsheet',
  ppt: 'presentation',
  pptx: 'presentation',
  odp: 'presentation',
};

export const ODF_ICONS: Record<string, string> = { odt: 'file-odt', ods: 'file-ods', odp: 'file-odp' };

/** Mirrors the backend cap. */
export const MAX_PREVIEW_SOURCE_BYTES = 20 * 1024 * 1024;

function extensionOf(att: CardAttachment): string {
  const name = att.name || '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function officePreviewKind(att: CardAttachment): OfficePreviewKind | null {
  const ext = extensionOf(att);
  return Object.hasOwn(OFFICE_EXTENSIONS, ext) ? OFFICE_EXTENSIONS[ext] : null;
}

export function odfIcon(att: CardAttachment): string | null {
  const ext = extensionOf(att);
  return Object.hasOwn(ODF_ICONS, ext) ? ODF_ICONS[ext] : null;
}

// The trailing filename segment is what the browser's built-in PDF viewer
// shows as its title (it ignores Content-Disposition there). Accepted
// trade-off: the name lands in access logs (see security.md).
export function pdfInlineUrl(fileId: string, accountId?: string | null, filename?: string): string {
  const namePart = encodeURIComponent(filename || 'bijlage.pdf');
  return `/api/mm/file/${fileId}/${namePart}?account_id=${accountId ?? ''}`;
}

/** The last path segment is the title in the browser's PDF viewer. */
export function pdfPreviewUrl(fileId: string, filename: string, accountId?: string | null): string {
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename || 'document';
  return `/api/mm/file/${fileId}/pdf/${encodeURIComponent(`${stem}.pdf`)}?account_id=${accountId ?? ''}`;
}

/** The in-modal fetch takes a constant name, which keeps real filenames out of
 *  ingress logs. */
export function pdfPreviewFetchUrl(fileId: string, accountId?: string | null): string {
  return `/api/mm/file/${fileId}/pdf/voorbeeld.pdf?account_id=${accountId ?? ''}`;
}

const GENERIC = 'Het voorbeeld kon niet worden gemaakt.';
const TOKEN_INVALID =
  'Je Mattermost-token is niet meer geldig. Koppel de server opnieuw in Instellingen.';
const FILE_GONE = 'Het bestand is niet meer beschikbaar.';
const RATE_LIMITED = 'Je vraagt te veel voorbeelden achter elkaar. Probeer het over een minuut opnieuw.';
const RETRYABLE: ReadonlySet<string> = new Set(['busy', 'unavailable']);
const DOCUMENT_PREVIEW_PROBLEM = /\/problems\/document-preview\/([^/?#]+)$/;

export interface PreviewFailure {
  message: string;
  retryable: boolean;
}

// The same sentence as the backend's `too-large` detail.
export const TOO_LARGE_FAILURE: PreviewFailure = {
  message: 'Dit bestand is te groot voor een voorbeeld.',
  retryable: false,
};

export function previewFailure(error: unknown): PreviewFailure {
  const generic = { message: GENERIC, retryable: false };
  if (!(error instanceof ApiError)) return generic;
  if (error.status === 401 && isMattermostTokenInvalid(error.body)) {
    return { message: TOKEN_INVALID, retryable: false };
  }
  const body = error.body as { type?: unknown; detail?: unknown } | null;
  const type = typeof body?.type === 'string' ? body.type : null;
  const code = type === null ? null : (DOCUMENT_PREVIEW_PROBLEM.exec(type)?.[1] ?? null);
  const detail =
    code !== null && typeof body?.detail === 'string' && body.detail.trim() ? body.detail : null;
  // slowapi's own 429 body carries no detail.
  if (error.status === 429) return { message: detail ?? RATE_LIMITED, retryable: true };
  if (code !== null) return { message: detail ?? GENERIC, retryable: RETRYABLE.has(code) };
  // A problem of another kind stays generic, whatever its status says.
  if (type !== null) return generic;
  return error.status === 404 ? { message: FILE_GONE, retryable: false } : generic;
}

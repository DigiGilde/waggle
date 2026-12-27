/**
 * Converted PDFs as blob URLs in this tab's memory only, never the HTTP cache
 * (docs/security.md). Keyed by account and file id: bytes never change under a
 * file id.
 */
import { requestBlob } from '../api/client';

export const MAX_CACHED_PDF_BYTES = 50 * 1024 * 1024;

export interface PdfPreviewTarget {
  accountId?: string | null;
  fileId: string;
  url: string;
}

/** The route's 401 for a linked Mattermost token that no longer works. It is
 *  not the Waggle session, so it must not send the user to the login page. */
export function isMattermostTokenInvalid(body: unknown): boolean {
  return (body as { detail?: unknown } | null)?.detail === 'token invalid';
}

type Entry = { url: string; size: number };
type Flight = { key: string; promise: Promise<string>; controller: AbortController; waiters: number };

const cache = new Map<string, Entry>();
const inflight = new Map<string, Flight>();
let cachedBytes = 0;

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

function store(key: string, blob: Blob): string {
  const entry = { url: URL.createObjectURL(blob), size: blob.size };
  cache.set(key, entry);
  cachedBytes += entry.size;
  for (const [oldKey, old] of cache) {
    if (cachedBytes <= MAX_CACHED_PDF_BYTES || oldKey === key) break;
    URL.revokeObjectURL(old.url);
    cache.delete(oldKey);
    cachedBytes -= old.size;
  }
  return entry.url;
}

function startFlight(key: string, url: string): Flight {
  const controller = new AbortController();
  const flight: Flight = { key, controller, waiters: 0, promise: Promise.resolve('') };
  flight.promise = (async () => {
    try {
      const blob = await requestBlob(url, {
        signal: controller.signal,
        skipAuthRedirect: isMattermostTokenInvalid,
      });
      if (controller.signal.aborted) throw abortError();
      // Whatever the response says: the viewer decides by the blob's type.
      return store(key, new Blob([blob], { type: 'application/pdf' }));
    } finally {
      if (inflight.get(key) === flight) inflight.delete(key);
    }
  })();
  inflight.set(key, flight);
  return flight;
}

function join(flight: Flight, signal?: AbortSignal): Promise<string> {
  flight.waiters++;
  return new Promise<string>((resolve, reject) => {
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      signal?.removeEventListener('abort', onAbort);
      flight.waiters--;
    };
    const onAbort = () => {
      leave();
      // The last one out stops the request, and a newcomer starts a fresh one.
      if (flight.waiters === 0) {
        if (inflight.get(flight.key) === flight) inflight.delete(flight.key);
        flight.controller.abort();
      }
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    flight.promise.then(
      (url) => {
        leave();
        resolve(url);
      },
      (error) => {
        leave();
        reject(error);
      },
    );
  });
}

/** A blob URL for the converted PDF, joining any request in flight. Rejects
 *  with ApiError or AbortError; neither is cached. */
export function loadPdfPreview(target: PdfPreviewTarget, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) return Promise.reject(abortError());
  const key = `${target.accountId ?? ''}:${target.fileId}`;
  const hit = cache.get(key);
  if (hit) {
    // Re-insert: a Map iterates in insertion order, so this makes it newest.
    cache.delete(key);
    cache.set(key, hit);
    return Promise.resolve(hit.url);
  }
  return join(inflight.get(key) ?? startFlight(key, target.url), signal);
}

export function clearPdfPreviewCache(): void {
  for (const flight of inflight.values()) flight.controller.abort();
  inflight.clear();
  for (const entry of cache.values()) URL.revokeObjectURL(entry.url);
  cache.clear();
  cachedBytes = 0;
}

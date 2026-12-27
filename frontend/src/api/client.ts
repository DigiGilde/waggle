/**
 * Typed fetch wrapper with credentials: 'include' and global 401 handling.
 */

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown, message: string) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export interface ApiResponse<T> {
  data: T;
  status: number;
}

type AuthListener = () => void;
const authExpiredListeners = new Set<AuthListener>();

export function onAuthExpired(listener: AuthListener): () => void {
  authExpiredListeners.add(listener);
  return () => authExpiredListeners.delete(listener);
}

function notifyAuthExpired() {
  authExpiredListeners.forEach((l) => {
    try {
      l();
    } catch {
      // ignore
    }
  });
}

export async function request<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  options: { skipAuthRedirect?: boolean } = {}
): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: 'include',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const contentType = response.headers.get('content-type') ?? '';
  let parsed: unknown;
  if (contentType.includes('application/json')) {
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
  } else {
    parsed = await response.text().catch(() => null);
  }

  if (response.status === 401 && !options.skipAuthRedirect) {
    notifyAuthExpired();
  }

  if (!response.ok) {
    const msg = formatApiErrorDetail(parsed) ?? `HTTP ${response.status}`;
    throw new ApiError(response.status, parsed, msg);
  }

  return parsed as T;
}

/**
 * GET a binary body. Failures throw ApiError with the parsed error body.
 * `skipAuthRedirect` is a flag or a predicate on that body for a 401 that is
 * not the Waggle session.
 */
export async function requestBlob(
  path: string,
  options: { signal?: AbortSignal; skipAuthRedirect?: boolean | ((body: unknown) => boolean) } = {}
): Promise<Blob> {
  const response = await fetch(path, {
    method: 'GET',
    credentials: 'include',
    signal: options.signal,
  });

  if (response.ok) return response.blob();

  const contentType = response.headers.get('content-type') ?? '';
  const parsed: unknown = contentType.includes('json')
    ? await response.json().catch(() => null)
    : null;

  const skip =
    typeof options.skipAuthRedirect === 'function'
      ? options.skipAuthRedirect(parsed)
      : options.skipAuthRedirect;
  if (response.status === 401 && !skip) {
    notifyAuthExpired();
  }

  throw new ApiError(response.status, parsed, formatApiErrorDetail(parsed) ?? `HTTP ${response.status}`);
}

/**
 * Turn the parsed JSON body of a non-2xx response into a human-readable
 * message. Handles both:
 *   - FastAPI's `{detail: "string"}` shape (HTTPException)
 *   - Pydantic's `{detail: [{loc, msg, type}, ...]}` validation-array shape
 *     (which would otherwise stringify as "[object Object]")
 */
function formatApiErrorDetail(parsed: unknown): string | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const detail = (parsed as { detail?: unknown }).detail;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    const parts: string[] = [];
    for (const item of detail) {
      if (item && typeof item === 'object') {
        const obj = item as { loc?: unknown[]; msg?: unknown; type?: unknown };
        const loc = Array.isArray(obj.loc)
          ? obj.loc.filter((p) => p !== 'body').join('.')
          : '';
        const msg = typeof obj.msg === 'string' ? obj.msg : 'invalid';
        parts.push(loc ? `${loc}: ${msg}` : msg);
      } else if (typeof item === 'string') {
        parts.push(item);
      }
    }
    if (parts.length > 0) return parts.join('; ');
  }
  if (typeof (parsed as { error?: unknown }).error === 'string') {
    return (parsed as { error: string }).error;
  }
  return null;
}

export const api = {
  get: <T>(path: string, opts?: { skipAuthRedirect?: boolean }) =>
    request<T>('GET', path, undefined, opts),
  post: <T>(path: string, body?: unknown, opts?: { skipAuthRedirect?: boolean }) =>
    request<T>('POST', path, body, opts),
  put: <T>(path: string, body?: unknown, opts?: { skipAuthRedirect?: boolean }) =>
    request<T>('PUT', path, body, opts),
  patch: <T>(path: string, body?: unknown, opts?: { skipAuthRedirect?: boolean }) =>
    request<T>('PATCH', path, body, opts),
  delete: <T>(path: string, body?: unknown, opts?: { skipAuthRedirect?: boolean }) =>
    request<T>('DELETE', path, body, opts),
};

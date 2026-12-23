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

/** A refusal (4xx) says the same thing the second time. Only a failure to
 *  answer is worth asking again. */
export function retryUnlessRefused(failures: number, error: Error): boolean {
  return failures < 2 && !(error instanceof ApiError && error.status < 500);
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

export interface RequestOptions {
  skipAuthRedirect?: boolean;
  /** Finish the request after the page is gone. The browser caps such a body
   *  at 64 KiB. */
  keepalive?: boolean;
}

export async function request<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  options: RequestOptions = {}
): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: 'include',
    keepalive: options.keepalive,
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
  get: <T>(path: string, opts?: RequestOptions) =>
    request<T>('GET', path, undefined, opts),
  post: <T>(path: string, body?: unknown, opts?: RequestOptions) =>
    request<T>('POST', path, body, opts),
  put: <T>(path: string, body?: unknown, opts?: RequestOptions) =>
    request<T>('PUT', path, body, opts),
  patch: <T>(path: string, body?: unknown, opts?: RequestOptions) =>
    request<T>('PATCH', path, body, opts),
  delete: <T>(path: string, body?: unknown, opts?: RequestOptions) =>
    request<T>('DELETE', path, body, opts),
};

/**
 * API client for /api/me/* endpoints. Handles plain + encrypted bundles
 * and surfaces RFC 9457 problem+json errors as ApiError with a `problem`
 * field for callers to inspect (e.g. to choose which UI message to show).
 */

export interface ExportRequest {
  encrypt: boolean;
}

export interface ExportResponse {
  filename: string;
  bundle: Record<string, unknown>;
  recovery_key: string | null;
}

export interface ImportRequest {
  dryRun: boolean;
  mode: 'merge' | 'replace';
  bundle: Record<string, unknown>;
  recovery_key?: string;
  apply_settings?: string[];
}

export interface SettingsDiffEntry {
  key: string;
  current: unknown;
  in_bundle: unknown;
}

export interface OutgoingStateCounts {
  added: number;
  skipped_existing: number;
  schedule_expired: number;
}

export interface ImportResponse {
  dry_run: boolean;
  mode: 'merge' | 'replace';
  cards: { added: number; skipped_existing: number };
  drafts: OutgoingStateCounts;
  scheduled: OutgoingStateCounts;
  notes: number;
  settings_diff: SettingsDiffEntry[];
  settings_applied: string[];
  replaced_existing: {
    cards: number;
    drafts: number;
    scheduled: number;
    notes: number;
    settings: number;
  } | null;
}

export interface ProblemDetail {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  [extension: string]: unknown;
}

export class ApiError extends Error {
  status: number;
  problem: ProblemDetail | null;
  body: unknown;
  constructor(status: number, body: unknown, message: string) {
    super(message);
    this.status = status;
    this.body = body;
    this.problem = isProblemDetail(body) ? body : null;
  }
}

function isProblemDetail(body: unknown): body is ProblemDetail {
  return (
    typeof body === 'object' &&
    body !== null &&
    typeof (body as Record<string, unknown>).type === 'string' &&
    typeof (body as Record<string, unknown>).title === 'string' &&
    typeof (body as Record<string, unknown>).status === 'number'
  );
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const contentType = response.headers.get('content-type') ?? '';
  let parsed: unknown = null;
  if (contentType.includes('json')) {
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const msg = isProblemDetail(parsed) ? parsed.title : `HTTP ${response.status}`;
    throw new ApiError(response.status, parsed, msg);
  }

  return parsed as T;
}

export function exportData(req: ExportRequest): Promise<ExportResponse> {
  return postJson<ExportResponse>('/api/me/export', req);
}

export function importData(req: ImportRequest): Promise<ImportResponse> {
  const path = req.dryRun ? '/api/me/import?dryRun=true' : '/api/me/import';
  const body: Partial<ImportRequest> = { ...req };
  delete body.dryRun;
  return postJson<ImportResponse>(path, body);
}

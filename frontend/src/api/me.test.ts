import { describe, expect, it, vi, beforeEach } from 'vitest';
import { exportData, importData } from './me';

describe('api/me', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('exportData posts to /api/me/export with encrypt flag', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          filename: 'waggle-export-2026-04-27.json',
          bundle: { format_version: 1, encrypted: false, exported_at: '...', data: {} },
          recovery_key: null,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    const result = await exportData({ encrypt: false });
    expect(fetchSpy).toHaveBeenCalledWith('/api/me/export', expect.objectContaining({
      method: 'POST',
      credentials: 'include',
    }));
    expect(result.filename).toBe('waggle-export-2026-04-27.json');
    expect(result.recovery_key).toBeNull();
  });

  it('exportData with encrypt=true returns recovery_key', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          filename: 'waggle-export-2026-04-27.json',
          bundle: { format_version: 1, encrypted: true, cipher: 'aes-256-gcm', nonce: 'AAAAAAAAAAAAAAAA', ciphertext: 'abc' },
          recovery_key: 'TEST-KEY',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    const result = await exportData({ encrypt: true });
    expect(result.recovery_key).toBe('TEST-KEY');
  });

  it('importData names the problem when a 413 is not problem+json', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response('Content Too Large', { status: 413 }));
    await expect(
      importData({ mode: 'merge', bundle: {} } as unknown as Parameters<typeof importData>[0]),
    ).rejects.toThrow('Het bestand is te groot.');
  });

  it('importData with dryRun=true uses query param', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({
        dry_run: true,
        mode: 'merge',
        cards: { added: 1, skipped_existing: 0 },
        drafts: { added: 0, skipped_existing: 0, schedule_expired: 0 },
        scheduled: { added: 0, skipped_existing: 0, schedule_expired: 0 },
        notes: 0,
        settings_diff: [],
        settings_applied: [],
        replaced_existing: null,
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    );

    await importData({
      dryRun: true,
      mode: 'merge',
      bundle: { format_version: 1, encrypted: false, exported_at: '...', data: { cards: [], settings: {} as never } },
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/me/import?dryRun=true',
      expect.anything()
    );
  });

  it('importData throws ApiError on 400 with problem+json body', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({
        type: '/problems/decryption-failed',
        title: 'Ontsleutelen mislukt',
        status: 400,
        detail: 'Wrong key',
      }), {
        status: 400,
        headers: { 'content-type': 'application/problem+json' },
      })
    );

    await expect(importData({
      dryRun: false,
      mode: 'merge',
      bundle: { format_version: 1, encrypted: true, cipher: 'aes-256-gcm', nonce: 'AAAAAAAAAAAAAAAA', ciphertext: 'abc' },
      recovery_key: 'wrong',
    })).rejects.toMatchObject({
      status: 400,
      problem: { type: '/problems/decryption-failed' },
    });
  });
});

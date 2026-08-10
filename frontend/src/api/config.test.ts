import { describe, expect, it, vi, beforeEach } from 'vitest';
import { getClientConfig } from './config';

describe('api/config', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('returns dev_login_available=true when backend says so', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ dev_login_available: true, dev_users: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const cfg = await getClientConfig();
    expect(cfg.dev_login_available).toBe(true);
  });

  it('returns dev_login_available=false when backend says so', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ dev_login_available: false, dev_users: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const cfg = await getClientConfig();
    expect(cfg.dev_login_available).toBe(false);
  });

  it('calls /api/config with GET', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ dev_login_available: false, dev_users: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    await getClientConfig();
    expect(fetchSpy).toHaveBeenCalledWith('/api/config', expect.objectContaining({ method: 'GET' }));
  });
});

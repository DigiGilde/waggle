import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountFilters } from '../lib/searchFilters';
import { ApiError, onAuthExpired } from './client';
import { searchAccount, timeZoneOffsetFor } from './search';

const FILTERS: AccountFilters = {
  from_user_ids: ['u1'],
  only_mine: true,
  channel_ids: ['c1'],
  date_from: '2026-07-01',
  date_to: null,
  include_archived: false,
  exact_words: true,
};

describe('searchAccount', () => {
  const fetchMock = vi.fn<typeof fetch>();

  function answer(status: number, body: unknown): void {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['één 🙂', '"een zin" -niet notar*', "l'été & <b>", 'x'.repeat(5000)])(
    'sends the words in the body and not in the URL: %.30s',
    async (terms) => {
      answer(200, { hits: [] });
      await searchAccount('a1', { terms, filters: FILTERS }, { timeZoneOffset: 7200 });

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('/api/mm/search');
      expect(init?.method).toBe('POST');
      expect(JSON.parse(init?.body as string)).toEqual({
        account_id: 'a1',
        terms,
        ...FILTERS,
        time_zone_offset: 7200,
      });
    },
  );

  it('passes the cursor of the page before on as it came', async () => {
    answer(200, { hits: [] });
    const olderThan = '2026-05-10T12:00:00.007000Z';
    await searchAccount('a1', { terms: 'x', filters: FILTERS }, { timeZoneOffset: 0, olderThan });
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string).older_than).toBe(olderThan);
  });

  it('does not take a dead Mattermost token for an ended Waggle session', async () => {
    const signedOut = vi.fn();
    const stop = onAuthExpired(signedOut);
    answer(401, { detail: 'token invalid' });
    await expect(
      searchAccount('a1', { terms: 'x', filters: FILTERS }, { timeZoneOffset: 0 }),
    ).rejects.toBeInstanceOf(ApiError);
    expect(signedOut).not.toHaveBeenCalled();
    stop();
  });
});

describe('timeZoneOffsetFor', () => {
  const originalTz = process.env.TZ;
  const winter = new Date('2026-12-23T10:00:00Z');

  beforeEach(() => {
    process.env.TZ = 'Europe/Amsterdam';
  });
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });

  it('is that of today without a period', () => {
    expect(timeZoneOffsetFor({ dateFrom: null, dateTo: null }, winter)).toBe(3600);
    expect(
      timeZoneOffsetFor({ dateFrom: null, dateTo: null }, new Date('2026-07-01T10:00:00Z')),
    ).toBe(7200);
  });

  it('is that of the first day, else of the last', () => {
    expect(timeZoneOffsetFor({ dateFrom: '2026-07-01', dateTo: '2026-12-01' }, winter)).toBe(7200);
    expect(timeZoneOffsetFor({ dateFrom: null, dateTo: '2026-07-01' }, winter)).toBe(7200);
  });

  it('takes noon on the day the clock changes', () => {
    expect(timeZoneOffsetFor({ dateFrom: '2026-03-29', dateTo: null }, winter)).toBe(7200);
    expect(timeZoneOffsetFor({ dateFrom: '2026-10-25', dateTo: null }, winter)).toBe(3600);
  });

  it('is negative west of UTC, follows half hours, and is a plain 0 on UTC', () => {
    process.env.TZ = 'America/New_York';
    expect(timeZoneOffsetFor({ dateFrom: null, dateTo: null }, winter)).toBe(-18000);
    process.env.TZ = 'Asia/Kolkata';
    expect(timeZoneOffsetFor({ dateFrom: null, dateTo: null }, winter)).toBe(19800);
    process.env.TZ = 'UTC';
    expect(timeZoneOffsetFor({ dateFrom: null, dateTo: null }, winter)).toBe(0);
  });
});

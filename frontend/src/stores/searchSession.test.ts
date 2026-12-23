import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../api/client';
import { searchAccount } from '../api/search';
import { EMPTY_FILTERS } from '../lib/searchFilters';
import type { SearchHit, SearchResponse } from '../types/api';
import { resetSearchSession, useSearchSession } from './searchSession';

vi.mock('../api/search', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/search')>()),
  searchAccount: vi.fn(),
}));

const ask = vi.mocked(searchAccount);
const session = useSearchSession();

const A = { id: 'a', label: 'Server A' };
const B = { id: 'b', label: 'Server B' };

const at = (minute: number) =>
  new Date(Date.parse('2026-12-01T09:00:00Z') + minute * 60_000).toISOString();

function hit(id: string, minute: number): SearchHit {
  return {
    channel_id: 'c1',
    exact: true,
    card: null,
    message: {
      post_id: id,
      message: id,
      author_id: 'u1',
      author_username: 'sam',
      author_display_name: 'Sam',
      author_avatar_version: 0,
      posted_at: at(minute),
      is_root: true,
      root_id: '',
      is_saved: false,
      attachments: [],
      reactions: [],
      reply_count: 0,
    },
  };
}

function form(id: string, minute: number): SearchHit {
  return { ...hit(id, minute), exact: false };
}

function page(hits: SearchHit[], more: Partial<SearchResponse> = {}): SearchResponse {
  return {
    hits,
    channels: {},
    older_cursor: null,
    search_unavailable: false,
    skipped_rest_of_day: false,
    also_found: [],
    current_user: { user_id: 'me', username: 'ik', display_name: 'Ik', mine: true, avatar_version: 0 },
    ...more,
  };
}

function deferred() {
  let resolve!: (p: SearchResponse) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<SearchResponse>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Answers by account, in the order they are asked. */
function serve(answers: Record<string, (SearchResponse | Error | Promise<SearchResponse>)[]>): void {
  ask.mockImplementation(async (accountId) => {
    const next = answers[accountId]?.shift();
    if (!next) throw new Error(`unexpected request for ${accountId}`);
    if (next instanceof Error) throw next;
    return next;
  });
}

const shown = () => session.hits.value.map((h) => h.message.post_id);

beforeEach(() => {
  ask.mockReset();
  resetSearchSession();
});

describe('search', () => {
  it('asks every server with the trimmed words and merges the answers', async () => {
    serve({ a: [page([hit('a1', 1)])], b: [page([hit('b2', 2)])] });
    session.terms.value = '  één "zin" 🙂 ';
    const done = session.search([A, B]);
    expect(session.isLoading.value).toBe(true);
    await done;

    expect(ask.mock.calls.map(([id, query]) => [id, query.terms])).toEqual([
      ['a', 'één "zin" 🙂'],
      ['b', 'één "zin" 🙂'],
    ]);
    expect(shown()).toEqual(['b2', 'a1']);
    expect(session.isLoading.value).toBe(false);
    expect(session.canLoadOlder.value).toBe(false);
    expect(session.submitted.value?.terms).toBe('één "zin" 🙂');
    expect(session.terms.value).toBe('  één "zin" 🙂 ');
    expect(session.accounts.value[0].currentUser?.user_id).toBe('me');
  });

  it.each(['', '   \n\t'])('drops the results when there is nothing to search for: %j', async (blank) => {
    serve({ a: [page([hit('a1', 1)])] });
    session.terms.value = 'x';
    await session.search([A]);
    session.terms.value = blank;
    await session.search([A]);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(session.submitted.value).toBeNull();
    expect(shown()).toEqual([]);
  });

  it('does not count leaving out archived channels as something to search for', async () => {
    session.filters.value = { ...EMPTY_FILTERS, includeArchived: false };
    await session.search([A]);
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks for the words as typed only when that is chosen, and never without a word', async () => {
    serve({ a: [page([]), page([])] });
    session.terms.value = 'x';
    await session.search([A]);
    session.filters.value = { ...EMPTY_FILTERS, exactWords: true };
    await session.search([A]);
    expect(ask.mock.calls.map(([, query]) => query.filters.exact_words)).toEqual([false, true]);
    session.terms.value = ' ';
    await session.search([A]);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('searches on filters alone', async () => {
    serve({ a: [page([])] });
    session.filters.value = { ...EMPTY_FILTERS, onlyMine: true };
    await session.search([A]);
    expect(ask.mock.calls[0][1]).toMatchObject({ terms: '', filters: { only_mine: true } });
  });

  // "Vorige maand" must not become another month under a search that is open
  // when the month turns.
  it('writes a named period out as days once, for every page of the search', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2026, 11, 31, 23, 50));
      serve({ a: [page([hit('a6', 6)], { older_cursor: at(6) }), page([hit('a4', 4)])] });
      session.filters.value = { ...EMPTY_FILTERS, period: 'last-month' };
      await session.search([A]);
      const days = { date_from: '2026-11-01', date_to: '2026-11-30' };
      expect(ask.mock.calls[0][1].filters).toMatchObject(days);
      expect(session.submitted.value?.filters).toMatchObject({
        period: null,
        dateFrom: '2026-11-01',
        dateTo: '2026-11-30',
      });
      expect(session.filters.value).toEqual({ ...EMPTY_FILTERS, period: 'last-month' });

      vi.setSystemTime(new Date(2027, 0, 1, 0, 10));
      await session.loadOlder();
      expect(ask.mock.calls[1][1].filters).toMatchObject(days);
      expect(ask.mock.calls[1][2].timeZoneOffset).toBe(ask.mock.calls[0][2].timeZoneOffset);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not ask a server the filters rule out, and names it', async () => {
    serve({ b: [page([hit('b1', 1)])] });
    session.terms.value = 'x';
    session.filters.value = {
      ...EMPTY_FILTERS,
      people: [{ accountId: 'b', userId: 'u7', label: 'Noor' }],
    };
    await session.search([A, B]);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][1].filters.from_user_ids).toEqual(['u7']);
    expect(session.skippedAccounts.value).toEqual([A]);
    expect(session.failedAccounts.value).toEqual([]);
  });

  it('shows what is in while another server is still busy', async () => {
    const slow = deferred();
    serve({ a: [page([hit('a1', 1)])], b: [slow.promise] });
    session.terms.value = 'x';
    const done = session.search([A, B]);
    await vi.waitFor(() => expect(shown()).toEqual(['a1']));
    expect(session.isLoading.value).toBe(true);
    slow.resolve(page([hit('b2', 2)]));
    await done;
    expect(shown()).toEqual(['b2', 'a1']);
  });

  it('never lets a slow answer land in a later search', async () => {
    const slow = deferred();
    const slowFailure = deferred();
    serve({ a: [slow.promise, page([hit('new', 1)])], b: [slowFailure.promise, page([])] });
    session.terms.value = 'oud';
    const first = session.search([A, B]);
    session.terms.value = 'nieuw';
    await session.search([A, B]);
    slow.resolve(page([hit('old', 9)]));
    slowFailure.reject(new ApiError(502, null, 'stuk'));
    await first;
    expect(shown()).toEqual(['new']);
    expect(session.failedAccounts.value).toEqual([]);
  });

  it('reports a server that does not search', async () => {
    serve({ a: [page([], { search_unavailable: true })] });
    session.terms.value = 'x';
    await session.search([A]);
    expect(session.accounts.value[0]).toMatchObject({ status: 'done', searchUnavailable: true });
  });
});

describe('failures', () => {
  it('names the server that failed, keeps the other, and retries only the one', async () => {
    const error = new ApiError(502, { detail: 'Mattermost kon niet zoeken.' }, 'x');
    serve({ a: [page([hit('a1', 1)])], b: [error, page([hit('b2', 2)])] });
    session.terms.value = 'x';
    await session.search([A, B]);
    expect(session.failedAccounts.value).toEqual([{ accountId: 'b', label: 'Server B', error }]);
    expect(shown()).toEqual(['a1']);

    // The field has moved on, and the retry is of what was submitted.
    session.terms.value = 'iets anders';
    session.filters.value.onlyMine = true;
    const retried = session.retry('b');
    expect(session.failedAccounts.value).toEqual([]);
    expect(session.isLoading.value).toBe(true);
    await retried;
    expect(ask).toHaveBeenCalledTimes(3);
    expect(ask.mock.calls[2][1]).toMatchObject({ terms: 'x', filters: { only_mine: false } });
    expect(shown()).toEqual(['b2', 'a1']);
  });

  it('retries nothing that did not fail', async () => {
    serve({ a: [page([])] });
    await session.retry('a');
    session.terms.value = 'x';
    await session.search([A]);
    await session.retry('a');
    await session.retry('unknown');
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

describe('loadOlder', () => {
  it('asks only the server at the cutoff, with its cursor and the same offset', async () => {
    serve({
      a: [page([hit('a9', 9), hit('a6', 6)], { older_cursor: at(6) }), page([hit('a4', 4)])],
      b: [page([hit('b8', 8), hit('b3', 3)], { older_cursor: at(3) })],
    });
    session.terms.value = 'x';
    await session.search([A, B]);
    expect(shown()).toEqual(['a9', 'b8', 'a6']);
    expect(session.heldBack.value).toBe(1);
    expect(session.canLoadOlder.value).toBe(true);

    const done = session.loadOlder();
    expect(session.isLoadingOlder.value).toBe(true);
    expect(session.isLoading.value).toBe(false);
    await done;
    expect(ask).toHaveBeenCalledTimes(3);
    const [id, , opts] = ask.mock.calls[2];
    expect(id).toBe('a');
    expect(opts.olderThan).toBe(at(6));
    expect(opts.timeZoneOffset).toBe(ask.mock.calls[0][2].timeZoneOffset);
    expect(shown()).toEqual(['a9', 'b8', 'a6', 'a4', 'b3']);
    expect(session.cutoff.value).toBe(at(3));
    expect(session.isLoadingOlder.value).toBe(false);
  });

  it('sends one request for two presses', async () => {
    const slow = deferred();
    serve({ a: [page([hit('a6', 6)], { older_cursor: at(6) }), slow.promise] });
    session.terms.value = 'x';
    await session.search([A]);
    const first = session.loadOlder();
    await session.loadOlder();
    slow.resolve(page([]));
    await first;
    expect(ask).toHaveBeenCalledTimes(2);
    expect(session.canLoadOlder.value).toBe(false);
  });

  it('keeps what is shown when it fails, and can be pressed again', async () => {
    const error = new ApiError(429, null, 'x');
    serve({
      a: [page([hit('a6', 6)], { older_cursor: at(6) }), error, page([hit('a5', 5)])],
    });
    session.terms.value = 'x';
    await session.search([A]);
    await session.loadOlder();
    expect(shown()).toEqual(['a6']);
    expect(session.olderFailures.value).toEqual([{ accountId: 'a', label: 'Server A', error }]);
    expect(session.failedAccounts.value).toEqual([]);
    expect(session.canLoadOlder.value).toBe(true);

    await session.loadOlder();
    expect(session.olderFailures.value).toEqual([]);
    expect(shown()).toEqual(['a6', 'a5']);
  });

  it('remembers that a page skipped the rest of a day', async () => {
    serve({
      a: [
        page([hit('a6', 6)], { older_cursor: at(6) }),
        page([hit('a5', 5)], { older_cursor: at(5), skipped_rest_of_day: true }),
        page([hit('a4', 4)]),
      ],
    });
    session.terms.value = 'x';
    await session.search([A]);
    await session.loadOlder();
    await session.loadOlder();
    expect(session.accounts.value[0].skippedRestOfDay).toBe(true);
  });

  it('drops an older page that arrives after a new search', async () => {
    const slow = deferred();
    serve({
      a: [page([hit('a6', 6)], { older_cursor: at(6) }), slow.promise, page([hit('new', 9)])],
    });
    session.terms.value = 'x';
    await session.search([A]);
    const older = session.loadOlder();
    await session.search([A]);
    slow.resolve(page([hit('late', 5)]));
    await older;
    expect(shown()).toEqual(['new']);
    expect(session.isLoadingOlder.value).toBe(false);
  });

  it('does nothing without a search', async () => {
    await session.loadOlder();
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('also found on', () => {
  const forms = (from: string, n: number) => Array.from({ length: n }, (_, i) => `${from}${i}`);

  it('joins the forms of all servers and pages, each once, in the order they came in', async () => {
    serve({
      a: [
        page([form('a9', 9)], { older_cursor: at(9), also_found: ['afspraken', 'notarissen'] }),
        page([form('a5', 5)], { also_found: ['afspraken', 'afgesproken'] }),
      ],
      b: [page([form('b10', 10)], { also_found: ['notarissen', 'reünies'] })],
    });
    session.terms.value = 'x';
    await session.search([A, B]);
    expect(session.alsoFound.value).toEqual(['afspraken', 'notarissen', 'reünies']);
    await session.loadOlder();
    expect(session.alsoFound.value).toEqual(['afspraken', 'notarissen', 'reünies', 'afgesproken']);
  });

  it('stops at eight, and an older page takes none of them away', async () => {
    serve({
      a: [
        page([form('a9', 9)], { older_cursor: at(9), also_found: forms('a', 4) }),
        page([], { also_found: forms('later', 8) }),
      ],
      b: [page([form('b10', 10)], { also_found: forms('b', 3) })],
    });
    session.terms.value = 'x';
    await session.search([A, B]);
    await session.loadOlder();
    expect(session.alsoFound.value).toEqual([...forms('a', 4), ...forms('b', 3), 'later0']);
  });

  it('forgets them with a new search, and with the server they came from', async () => {
    serve({
      // The other order: only a list that starts empty gives a, b.
      a: [page([form('a0', 0)], { also_found: ['b', 'a'] }), page([form('a1', 1)], { also_found: ['a'] })],
      b: [page([]), page([form('b2', 2)], { also_found: ['b'] })],
    });
    session.terms.value = 'x';
    await session.search([A, B]);
    await session.search([A, B]);
    expect(session.alsoFound.value).toEqual(['a', 'b']);
    session.reconcile(['b']);
    expect(session.alsoFound.value).toEqual(['b']);
    session.clear();
    expect(session.alsoFound.value).toEqual([]);
  });

  it('puts the forms of a server shown later behind the ones already there', async () => {
    serve({
      a: [page([form('a20', 20)], { also_found: forms('a', 5) })],
      b: [page([form('b50', 50)], { older_cursor: at(50), also_found: forms('b', 5) }), page([])],
    });
    session.terms.value = 'x';
    await session.search([A, B]);
    expect(shown()).toEqual(['b50']);
    expect(session.alsoFound.value).toEqual(forms('b', 5));
    await session.loadOlder();
    expect(shown()).toEqual(['b50', 'a20']);
    expect(session.alsoFound.value).toEqual([...forms('b', 5), ...forms('a', 3)]);
  });

  it('puts a form that left the line behind the ones shown when it comes back', async () => {
    serve({
      a: [page([form('a20', 20)], { also_found: forms('a', 5) })],
      b: [
        new Error('down'),
        page([form('b50', 50)], { older_cursor: at(50), also_found: forms('b', 5) }),
        page([]),
      ],
    });
    session.terms.value = 'x';
    await session.search([A, B]);
    expect(session.alsoFound.value).toEqual(forms('a', 5));
    await session.retry('b');
    expect(shown()).toEqual(['b50']);
    expect(session.alsoFound.value).toEqual(forms('b', 5));
    await session.loadOlder();
    expect(shown()).toEqual(['b50', 'a20']);
    expect(session.alsoFound.value).toEqual([...forms('b', 5), ...forms('a', 3)]);
  });

  it('keeps the shown forms in place when one of an unlinked server comes back', async () => {
    serve({
      a: [page([form('a60', 60)], { also_found: ['x'] })],
      b: [
        page([form('b50', 50)], { older_cursor: at(50), also_found: forms('b', 8) }),
        page([form('b40', 40)], { also_found: ['x'] }),
      ],
    });
    session.terms.value = 'x';
    await session.search([A, B]);
    expect(session.alsoFound.value).toEqual(['x', ...forms('b', 7)]);
    session.reconcile(['b']);
    expect(session.alsoFound.value).toEqual(forms('b', 8));
    await session.loadOlder();
    expect(shown()).toEqual(['b50', 'b40']);
    expect(session.alsoFound.value).toEqual(forms('b', 8));
  });

  it('names the forms once the last server is in, also when that one fails or is unlinked', async () => {
    const slow = deferred();
    serve({
      a: [page([form('a1', 1)], { also_found: ['a'] }), page([form('a1', 1)], { also_found: ['a'] })],
      b: [new Error('down'), slow.promise],
    });
    session.terms.value = 'x';
    await session.search([A, B]);
    expect(session.alsoFound.value).toEqual(['a']);

    const again = session.search([A, B]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(session.alsoFound.value).toEqual([]);
    session.reconcile(['a']);
    expect(session.alsoFound.value).toEqual(['a']);
    slow.resolve(page([]));
    await again;
  });

  it('names no form until a hit it brought is shown', async () => {
    serve({
      a: [
        page([hit('a55', 55), form('a50', 50)], { older_cursor: at(50), also_found: ['afspraken'] }),
        page([]),
      ],
      b: [page([form('b20', 20)], { also_found: ['notarissen'] })],
      c: [page([hit('c60', 60)], { also_found: ['reünies'] })],
    });
    session.terms.value = 'x';
    await session.search([A, B, { id: 'c', label: 'C' }]);
    expect(shown()).toEqual(['c60', 'a55', 'a50']);
    expect(session.alsoFound.value).toEqual(['afspraken']);
    await session.loadOlder();
    expect(shown()).toEqual(['c60', 'a55', 'a50', 'b20']);
    expect(session.alsoFound.value).toEqual(['afspraken', 'notarissen']);
  });
});

describe('best first', () => {
  const form = (id: string, minute: number) => ({ ...hit(id, minute), exact: false });

  it('reorders what is held and asks nothing', async () => {
    serve({ a: [page([form('a9', 9), hit('a1', 1)])], b: [page([form('b5', 5), hit('b3', 3)])] });
    session.terms.value = 'x';
    await session.search([A, B]);
    expect(shown()).toEqual(['a9', 'b5', 'b3', 'a1']);
    session.bestFirst.value = true;
    expect(shown()).toEqual(['b3', 'a1', 'a9', 'b5']);
    session.bestFirst.value = false;
    expect(shown()).toEqual(['a9', 'b5', 'b3', 'a1']);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('puts the hits of an older page in their own part', async () => {
    serve({
      a: [page([form('a9', 9), hit('a8', 8)], { older_cursor: at(8) }), page([hit('a7', 7), form('a6', 6)])],
    });
    session.terms.value = 'x';
    await session.search([A]);
    session.bestFirst.value = true;
    await session.loadOlder();
    expect(shown()).toEqual(['a8', 'a7', 'a9', 'a6']);
  });

  it('has something to choose only with hits of both kinds in the list', async () => {
    serve({
      a: [
        page([hit('a1', 1)]),
        page([form('a1', 1)]),
        page([hit('a9', 9), form('held', 2)], { older_cursor: null }),
        page([hit('a9', 9), form('a2', 2)]),
      ],
      b: [page([], { older_cursor: at(5) })],
    });
    session.terms.value = 'x';
    expect(session.hasBothKinds.value).toBe(false);
    await session.search([A]);
    expect(session.hasBothKinds.value).toBe(false);
    await session.search([A]);
    expect(session.hasBothKinds.value).toBe(false);
    // The other kind is held back below the cutoff of B.
    await session.search([A, B]);
    expect(session.heldBack.value).toBe(1);
    expect(session.hasBothKinds.value).toBe(false);
    await session.search([A]);
    expect(session.hasBothKinds.value).toBe(true);
  });

  it('is off after a new search and after a reset, and stays on over a retry', async () => {
    serve({
      a: [page([hit('a1', 1)]), page([hit('a1', 1)])],
      b: [new ApiError(502, null, 'x'), page([]), page([])],
    });
    session.terms.value = 'x';
    await session.search([A, B]);
    session.bestFirst.value = true;
    await session.retry('b');
    expect(session.bestFirst.value).toBe(true);
    await session.search([A, B]);
    expect(session.bestFirst.value).toBe(false);
    session.bestFirst.value = true;
    resetSearchSession();
    expect(session.bestFirst.value).toBe(false);
  });
});

describe('clearing', () => {
  it('clear drops the results and keeps the field and the filters', async () => {
    const slow = deferred();
    serve({ a: [slow.promise] });
    session.terms.value = 'x';
    session.filters.value.onlyMine = true;
    const done = session.search([A]);
    session.clear();
    slow.resolve(page([hit('a1', 1)]));
    await done;
    expect(session.submitted.value).toBeNull();
    expect(session.accounts.value).toEqual([]);
    expect(session.terms.value).toBe('x');
    expect(session.filters.value.onlyMine).toBe(true);
  });

  it('resetSearchSession forgets everything, also a filter list changed in place', async () => {
    serve({ a: [page([hit('a1', 1)])] });
    session.terms.value = 'geheim';
    session.filters.value.people.push({ accountId: 'a', userId: 'u1', label: 'Sam' });
    await session.search([A]);
    resetSearchSession();
    expect(session.terms.value).toBe('');
    expect(session.filters.value).toEqual(EMPTY_FILTERS);
    expect(EMPTY_FILTERS.people).toEqual([]);
    expect(session.submitted.value).toBeNull();
    expect(shown()).toEqual([]);
  });

  it('writes nothing to browser storage', async () => {
    serve({ a: [page([hit('a1', 1)])] });
    localStorage.clear();
    sessionStorage.clear();
    session.terms.value = 'geheim';
    await session.search([A]);
    expect(localStorage.length + sessionStorage.length).toBe(0);
  });
});

describe('startIn', () => {
  it('starts over within one channel: no words, no results, no other filter', async () => {
    serve({ a: [page([hit('a1', 1)])] });
    session.terms.value = 'x';
    session.filters.value = { ...EMPTY_FILTERS, onlyMine: true, period: 'last-month' };
    await session.search([A]);

    const channel = { accountId: 'a', channelId: 'c1', label: 'Algemeen' };
    session.startIn(channel);
    expect(session.terms.value).toBe('');
    expect(session.submitted.value).toBeNull();
    expect(shown()).toEqual([]);
    expect(session.filters.value).toEqual({ ...EMPTY_FILTERS, channels: [channel] });
    expect(session.filters.value.channels[0]).not.toBe(channel);
    expect(EMPTY_FILTERS.channels).toEqual([]);
  });

  it('drops an answer that was still on its way', async () => {
    const slow = deferred();
    serve({ a: [slow.promise] });
    session.terms.value = 'x';
    const done = session.search([A]);
    session.startIn({ accountId: 'a', channelId: 'c1', label: 'Algemeen' });
    slow.resolve(page([hit('late', 1)]));
    await done;
    expect(shown()).toEqual([]);
  });
});

describe('reconcile', () => {
  const NOOR_ON_B = { accountId: 'b', userId: 'u7', label: 'Noor' };
  const SAM_ON_A = { accountId: 'a', userId: 'u1', label: 'Sam' };
  const X_ON_B = { accountId: 'b', channelId: 'c9', label: 'X' };

  it('drops the hits, failures and filters of a server that is gone, and keeps the rest', async () => {
    serve({ a: [page([hit('a1', 1)])], b: [page([hit('b2', 2)])] });
    session.terms.value = 'x';
    session.filters.value = {
      ...EMPTY_FILTERS,
      onlyMine: true,
      people: [SAM_ON_A, NOOR_ON_B],
    };
    await session.search([A, B]);
    session.filters.value = { ...session.filters.value, channels: [X_ON_B] };
    expect(shown()).toEqual(['b2', 'a1']);

    session.reconcile(['a']);
    expect(shown()).toEqual(['a1']);
    expect(session.accounts.value.map((a) => a.accountId)).toEqual(['a']);
    expect(session.filters.value).toEqual({ ...EMPTY_FILTERS, onlyMine: true, people: [SAM_ON_A] });
    expect(session.terms.value).toBe('x');
    expect(session.submitted.value?.terms).toBe('x');
  });

  it('forgets everything when none of the searched servers is left', async () => {
    serve({ a: [page([hit('a1', 1)])] });
    session.terms.value = 'geheim';
    session.filters.value.onlyMine = true;
    await session.search([A]);

    session.reconcile(['c']);
    expect(shown()).toEqual([]);
    expect(session.submitted.value).toBeNull();
    expect(session.terms.value).toBe('');
    expect(session.filters.value).toEqual(EMPTY_FILTERS);
  });

  // Noor is on B, so only B is asked. A is skipped and proves it is the same user.
  it('keeps the words when a skipped server of the same search is still linked', async () => {
    serve({ b: [page([hit('b2', 2)])] });
    session.terms.value = 'notaris';
    session.filters.value = { ...EMPTY_FILTERS, dateFrom: '2026-12-01', people: [NOOR_ON_B] };
    await session.search([A, B]);
    expect(session.skippedAccounts.value).toEqual([A]);

    session.reconcile(['a']);
    expect(shown()).toEqual([]);
    expect(session.submitted.value).toBeNull();
    expect(session.skippedAccounts.value).toEqual([]);
    expect(session.terms.value).toBe('notaris');
    expect(session.filters.value).toEqual({ ...EMPTY_FILTERS, dateFrom: '2026-12-01' });
  });

  it('does not let an answer of a server that is gone land', async () => {
    const slow = deferred();
    serve({ a: [page([hit('a1', 1)])], b: [slow.promise] });
    session.terms.value = 'x';
    const done = session.search([A, B]);
    session.reconcile(['a']);
    slow.resolve(page([hit('b2', 2)]));
    await done;
    expect(shown()).toEqual(['a1']);
    expect(session.isLoading.value).toBe(false);
  });

  // Person on B, channel on A: no server was asked. Without B only one filter is left.
  it('drops a "not asked" outcome that no longer holds, and keeps the words', async () => {
    session.terms.value = 'x';
    session.filters.value = {
      ...EMPTY_FILTERS,
      people: [NOOR_ON_B],
      channels: [{ accountId: 'a', channelId: 'c1', label: 'Algemeen' }],
    };
    await session.search([A, B]);
    expect(session.skippedAccounts.value).toEqual([A, B]);

    session.reconcile(['a']);
    expect(session.skippedAccounts.value).toEqual([]);
    expect(session.submitted.value).toBeNull();
    expect(session.terms.value).toBe('x');
    expect(session.filters.value.people).toEqual([]);
    expect(session.filters.value.channels).toHaveLength(1);

    session.filters.value = { ...session.filters.value, people: [NOOR_ON_B] };
    await session.search([A, B]);
    session.reconcile(['c']);
    expect(session.terms.value).toBe('');
  });

  it('no longer names a skipped server that is gone', async () => {
    serve({ a: [page([hit('a1', 1)])] });
    session.terms.value = 'x';
    session.filters.value = { ...EMPTY_FILTERS, people: [SAM_ON_A] };
    await session.search([A, B]);
    expect(session.skippedAccounts.value).toEqual([B]);
    session.reconcile(['a']);
    expect(session.skippedAccounts.value).toEqual([]);
    expect(shown()).toEqual(['a1']);
  });

  it('changes nothing while every server is still there, or before a search', async () => {
    session.terms.value = 'half getypt';
    session.reconcile(['c']);
    expect(session.terms.value).toBe('half getypt');

    serve({ a: [page([hit('a1', 1)])], b: [page([])] });
    session.filters.value.onlyMine = true;
    await session.search([A, B]);
    const { accounts, filters } = session;
    const before = [accounts.value, filters.value];
    session.reconcile(['b', 'a', 'c']);
    expect(accounts.value).toBe(before[0]);
    expect(filters.value).toBe(before[1]);
  });
});

describe('updateHit', () => {
  const card = { id: 'k1', track: 'todo', completed: false } as const;

  it('changes the one hit of that server and message', async () => {
    serve({ a: [page([hit('same', 1), hit('a2', 2)])], b: [page([hit('same', 3)])] });
    session.terms.value = 'x';
    await session.search([A, B]);

    session.updateHit('a', 'same', (h) => ({ ...h, card }));
    expect(
      session.hits.value.map((h) => [h.accountId, h.message.post_id, h.card]),
    ).toEqual([
      ['b', 'same', null],
      ['a', 'a2', null],
      ['a', 'same', card],
    ]);
  });

  it('ignores a hit that is no longer held', async () => {
    serve({ a: [page([hit('a1', 1)])] });
    session.terms.value = 'x';
    await session.search([A]);
    session.updateHit('a', 'weg', (h) => ({ ...h, card }));
    session.updateHit('b', 'a1', (h) => ({ ...h, card }));
    expect(session.hits.value.map((h) => h.card)).toEqual([null]);
  });
});

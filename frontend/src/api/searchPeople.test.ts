import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { type Mock, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';

vi.mock('./client', async () => {
  const actual = await vi.importActual<typeof import('./client')>('./client');
  return { ...actual, api: { get: vi.fn(), post: vi.fn() } };
});

import { ApiError, api } from './client';
import { isPersonQuery, personQuery, useSearchPeople } from './searchPeople';

const ACCOUNTS = [
  { id: 'a1', label: 'Rijksoverheid' },
  { id: 'a2', label: 'Gemeente' },
];

function setup(typed: string) {
  const query = ref(typed);
  let result!: ReturnType<typeof useSearchPeople>;
  mount(
    defineComponent({
      setup() {
        result = useSearchPeople(query, ACCOUNTS);
        return () => null;
      },
    }),
    { global: { plugins: [[VueQueryPlugin, { queryClient: new QueryClient() }]] } },
  );
  return { query, result };
}

beforeEach(() => {
  (api.post as Mock).mockReset();
});

describe('personQuery', () => {
  it.each([
    ['', ''],
    ['   ', ''],
    ['  noor  ', 'noor'],
    ['één', 'één'],
    ['e\u0301e\u0301n', 'één'],
    ["d'Angelo", 'd Angelo'],
    ['"Noor" 🙂', 'Noor'],
    ['sam@example.com', 'sam@example.com'],
  ])('%j becomes %j', (typed, sent) => {
    expect(personQuery(typed)).toBe(sent);
  });

  it('stays within the length the endpoint accepts', () => {
    expect(personQuery('a'.repeat(500))).toHaveLength(64);
  });

  it('needs two characters it can send', () => {
    expect(isPersonQuery('n')).toBe(false);
    expect(isPersonQuery('n!')).toBe(false);
    expect(isPersonQuery('no')).toBe(true);
  });
});

describe('useSearchPeople', () => {
  it('asks every server in the body and keeps the account with each person', async () => {
    (api.post as Mock).mockImplementation((_url, body: { account_id: string }) =>
      Promise.resolve({
        items: [
          { display_name: 'Noor', mm_user_id: `u-${body.account_id}` },
          { display_name: 'Zonder id', mm_user_id: null },
        ],
      }),
    );
    const { result } = setup('noor');
    await flushPromises();

    expect((api.post as Mock).mock.calls).toEqual(
      ACCOUNTS.map((a) => [
        '/api/mm/people',
        { account_id: a.id, q: 'noor', team_ids: [] },
        { skipAuthRedirect: true },
      ]),
    );
    expect(result.value.people.map((p) => [p.accountId, p.accountLabel, p.target.mm_user_id])).toEqual([
      ['a1', 'Rijksoverheid', 'u-a1'],
      ['a2', 'Gemeente', 'u-a2'],
    ]);
    expect(result.value.isLoading).toBe(false);
  });

  it('asks nothing for a name that is too short', async () => {
    const { result } = setup(' n ');
    await flushPromises();
    expect(api.post).not.toHaveBeenCalled();
    expect(result.value).toEqual({ people: [], failedLabels: [], isLoading: false });
  });

  it('names the server that refused and keeps the other', async () => {
    (api.post as Mock).mockImplementation((_url, body: { account_id: string }) =>
      body.account_id === 'a2'
        ? Promise.reject(new ApiError(401, null, 'mattermost token invalid'))
        : Promise.resolve({ items: [{ display_name: 'Noor', mm_user_id: 'u1' }] }),
    );
    const { result } = setup('noor');
    await flushPromises();
    expect(result.value.people).toHaveLength(1);
    expect(result.value.failedLabels).toEqual(['Gemeente']);
  });
});

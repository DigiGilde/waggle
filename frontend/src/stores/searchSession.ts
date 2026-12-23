/**
 * The search page's state, kept outside the component so that "Terug" from a
 * channel shows the same results without asking again. Memory only: what
 * someone searches for, and what it found, is never persisted, logged or put
 * in a URL.
 */
import { computed, ref, shallowRef } from 'vue';

import { searchAccount, timeZoneOffsetFor } from '../api/search';
import {
  accountFilters,
  EMPTY_FILTERS,
  isNarrowed,
  withDays,
  type SearchFilterChannel,
  type SearchFilters,
} from '../lib/searchFilters';
import {
  appendOlder,
  mergeHits,
  olderTargets,
  wordsFirst,
  type AccountHits,
} from '../lib/searchMerge';
import type { SearchHit, SearchResponse } from '../types/api';

const MAX_ALSO_FOUND = 8;

export interface SearchAccount {
  id: string;
  label: string;
}

export interface SubmittedSearch {
  /** Trimmed. */
  terms: string;
  filters: SearchFilters;
  /** Fixed here, so every page of one search cuts its days the same way. */
  timeZoneOffset: number;
}

export interface AccountSearch extends AccountHits {
  /** Of the first page. */
  status: 'loading' | 'done' | 'failed';
  error: Error | null;
  currentUser: SearchResponse['current_user'] | null;
  searchUnavailable: boolean;
  /** One of the pages could not hold all hits of a day. */
  skippedRestOfDay: boolean;
  olderLoading: boolean;
  /** Why the last older page did not come. What is shown stays. */
  olderError: Error | null;
}

export interface AccountFailure {
  accountId: string;
  label: string;
  error: Error;
}

function copyFilters(f: Readonly<SearchFilters>): SearchFilters {
  return {
    ...f,
    people: f.people.map((p) => ({ ...p })),
    channels: f.channels.map((c) => ({ ...c })),
  };
}

const terms = ref('');
const filters = ref<SearchFilters>(copyFilters(EMPTY_FILTERS));
const submitted = shallowRef<SubmittedSearch | null>(null);
const accounts = shallowRef<AccountSearch[]>([]);
const skippedAccounts = shallowRef<SearchAccount[]>([]);
/** The forms of the servers with a shown hit a form brought, in the order they
 *  were shown: a later page must not push one over the maximum, so one that
 *  left the line comes back at the end. */
const seenForms = shallowRef<string[]>([]);
/** The hits with the words as typed first, for this search only. */
const bestFirst = ref(false);

/** Counts searches: an answer that carries an older number is dropped. */
let run = 0;

function blank({ id, label }: SearchAccount): AccountSearch {
  return {
    accountId: id,
    label,
    hits: [],
    channels: {},
    olderCursor: null,
    alsoFound: [],
    status: 'loading',
    error: null,
    currentUser: null,
    searchUnavailable: false,
    skippedRestOfDay: false,
    olderLoading: false,
    olderError: null,
  };
}

function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error('search failed');
}

function update(accountId: string, change: (held: AccountSearch) => AccountSearch): void {
  accounts.value = accounts.value.map((a) => (a.accountId === accountId ? change(a) : a));
}

function ask(accountId: string, query: SubmittedSearch, olderThan?: string) {
  const own = accountFilters(query.filters, accountId);
  if (!own) throw new Error('account cannot hold a match');
  return searchAccount(
    accountId,
    { terms: query.terms, filters: own },
    { timeZoneOffset: query.timeZoneOffset, olderThan },
  );
}

/** Waits for the last first page: until then a shown hit can still end up
 *  held back. */
function noteShownForms(): void {
  if (accounts.value.some((a) => a.status === 'loading')) return;
  const forms = accounts.value
    .filter((a) => formAccounts.value.has(a.accountId))
    .flatMap((a) => a.alsoFound);
  seenForms.value = [...new Set([...seenForms.value.filter((f) => forms.includes(f)), ...forms])];
}

async function loadFirst(accountId: string, query: SubmittedSearch): Promise<void> {
  const mine = run;
  try {
    const page = await ask(accountId, query);
    if (mine !== run) return;
    update(accountId, (held) => ({
      ...held,
      status: 'done',
      error: null,
      hits: page.hits,
      channels: page.channels,
      olderCursor: page.older_cursor,
      alsoFound: page.also_found,
      currentUser: page.current_user,
      searchUnavailable: page.search_unavailable,
      skippedRestOfDay: page.skipped_rest_of_day,
    }));
  } catch (e) {
    if (mine !== run) return;
    update(accountId, (held) => ({ ...held, status: 'failed', error: asError(e) }));
  }
  noteShownForms();
}

async function loadOlderOf(held: AccountSearch, query: SubmittedSearch): Promise<void> {
  const mine = run;
  const { accountId, olderCursor } = held;
  if (olderCursor === null) return;
  update(accountId, (a) => ({ ...a, olderLoading: true, olderError: null }));
  try {
    const page = await ask(accountId, query, olderCursor);
    if (mine !== run) return;
    update(accountId, (a) => ({
      ...appendOlder(a, page),
      skippedRestOfDay: a.skippedRestOfDay || page.skipped_rest_of_day,
      olderLoading: false,
    }));
    noteShownForms();
  } catch (e) {
    if (mine !== run) return;
    update(accountId, (a) => ({ ...a, olderLoading: false, olderError: asError(e) }));
  }
}

/** Drops the results. The field and the filters stay. */
function clear(): void {
  run += 1;
  submitted.value = null;
  accounts.value = [];
  skippedAccounts.value = [];
  seenForms.value = [];
  bestFirst.value = false;
}

/** Resolves once every account has answered or failed. It never rejects. */
async function search(connected: readonly SearchAccount[]): Promise<void> {
  const dated = withDays(copyFilters(filters.value));
  const query: SubmittedSearch = {
    terms: terms.value.trim(),
    filters: dated,
    timeZoneOffset: timeZoneOffsetFor(dated),
  };
  clear();
  if (!query.terms && !isNarrowed(query.filters)) return;

  const asked: SearchAccount[] = [];
  const skipped: SearchAccount[] = [];
  for (const { id, label } of connected) {
    (accountFilters(query.filters, id) ? asked : skipped).push({ id, label });
  }
  submitted.value = query;
  accounts.value = asked.map(blank);
  skippedAccounts.value = skipped;
  await Promise.all(asked.map(({ id }) => loadFirst(id, query)));
}

/** Asks again for a first page that failed. */
async function retry(accountId: string): Promise<void> {
  const held = accounts.value.find((a) => a.accountId === accountId);
  if (!submitted.value || held?.status !== 'failed') return;
  update(accountId, (a) => ({ ...a, status: 'loading', error: null }));
  await loadFirst(accountId, submitted.value);
}

const isLoadingOlder = computed(() => accounts.value.some((a) => a.olderLoading));

/** Also the retry after a failed older page: that account still has its cursor. */
async function loadOlder(): Promise<void> {
  const query = submitted.value;
  if (!query || isLoadingOlder.value) return;
  const targets = olderTargets(accounts.value);
  await Promise.all(
    accounts.value
      .filter((a) => targets.includes(a.accountId))
      .map((a) => loadOlderOf(a, query)),
  );
}

// An account that is still loading or failed has no hits and no cursor, so it
// takes no part in the merge.
const merged = computed(() => mergeHits(accounts.value));
const hits = computed(() =>
  bestFirst.value ? wordsFirst(merged.value.hits) : merged.value.hits,
);

// The servers with a shown hit a form brought: one that is held back does not count.
const formAccounts = computed(
  () => new Set(merged.value.hits.filter((hit) => !hit.exact).map((hit) => hit.accountId)),
);

// Asked per account, so the forms of a server that was unlinked go with it.
const alsoFound = computed(() =>
  seenForms.value
    .filter((form) =>
      accounts.value.some((a) => formAccounts.value.has(a.accountId) && a.alsoFound.includes(form)),
    )
    .slice(0, MAX_ALSO_FOUND),
);

function failures(errorOf: (a: AccountSearch) => Error | null): AccountFailure[] {
  return accounts.value.flatMap((a) => {
    const error = errorOf(a);
    return error ? [{ accountId: a.accountId, label: a.label, error }] : [];
  });
}

/** Writes the reader's own action on a held hit back into it. */
function updateHit(accountId: string, postId: string, change: (hit: SearchHit) => SearchHit): void {
  update(accountId, (held) => ({
    ...held,
    hits: held.hits.map((hit) => (hit.message.post_id === postId ? change(hit) : hit)),
  }));
}

/** Drops what belongs to servers that are not linked any more. With none of
 *  them left this may be another user, so then the words go too. */
function reconcile(linkedIds: readonly string[]): void {
  const isLinked = (id: string) => linkedIds.includes(id);
  const held = accounts.value.filter((a) => isLinked(a.accountId));
  const skipped = skippedAccounts.value.filter((a) => isLinked(a.id));
  const askedNone = accounts.value.length === 0;

  if (submitted.value && held.length === 0 && skipped.length === 0) {
    resetSearchSession();
    return;
  }
  const { people, channels } = filters.value;
  if (![...people, ...channels].every((f) => isLinked(f.accountId))) {
    filters.value = {
      ...filters.value,
      people: people.filter((p) => isLinked(p.accountId)),
      channels: channels.filter((c) => isLinked(c.accountId)),
    };
  }
  if (!askedNone && held.length === 0) {
    clear();
    return;
  }
  if (held.length < accounts.value.length) {
    accounts.value = held;
    noteShownForms();
  }
  if (skipped.length < skippedAccounts.value.length) {
    // That no server could match was judged with a filter that is gone.
    if (askedNone) clear();
    else skippedAccounts.value = skipped;
  }
}

/** A new search within one channel or conversation: the words are still to come. */
function startIn(channel: SearchFilterChannel): void {
  clear();
  terms.value = '';
  filters.value = { ...copyFilters(EMPTY_FILTERS), channels: [{ ...channel }] };
}

const session = {
  /** The text in the field, not what was searched for: see `submitted`. */
  terms,
  filters,
  submitted: computed(() => submitted.value),
  accounts: computed(() => accounts.value),

  /** Newest first, or as `bestFirst` says. */
  hits,
  bestFirst,
  /** Both hits with the words as typed and hits with only another form are
   *  shown: without that `bestFirst` has nothing to reorder. */
  hasBothKinds: computed(
    () => merged.value.hits.some((hit) => hit.exact) && merged.value.hits.some((hit) => !hit.exact),
  ),
  /** The other word forms the hits were found on. */
  alsoFound,
  cutoff: computed(() => merged.value.cutoff),
  heldBack: computed(() => merged.value.heldBack),
  /** A first page is on its way. */
  isLoading: computed(() => accounts.value.some((a) => a.status === 'loading')),
  isLoadingOlder,
  canLoadOlder: computed(() => merged.value.cutoff !== null),
  failedAccounts: computed(() => failures((a) => a.error)),
  olderFailures: computed(() => failures((a) => a.olderError)),
  /** Not asked: the filters name a person or channel on another server. */
  skippedAccounts: computed(() => skippedAccounts.value),

  search,
  startIn,
  loadOlder,
  retry,
  updateHit,
  reconcile,
  clear,
};

export function useSearchSession() {
  return session;
}

/** Forgets everything, the field and the filters too: for when the user
 *  changes, and for tests. */
export function resetSearchSession(): void {
  clear();
  terms.value = '';
  filters.value = copyFilters(EMPTY_FILTERS);
}

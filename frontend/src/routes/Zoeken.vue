<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';

import { ApiError } from '../api/client';
import { useAccounts } from '../api/hooks';
import { useAllTargets } from '../api/mmCompose';
import { isRateLimited, isTokenExpired } from '../api/unread';
import ImageLightbox from '../components/cards/ImageLightbox.vue';
import PageShell from '../components/PageShell.vue';
import NameMatches from '../components/search/NameMatches.vue';
import OwnMatches from '../components/search/OwnMatches.vue';
import SearchFiltersSheet from '../components/search/SearchFilters.vue';
import SearchHit from '../components/search/SearchHit.vue';
import { useImageLightbox } from '../composables/useImageLightbox';
import { postPermalink } from '../lib/mmLinks';
import {
  filterTokens,
  isNarrowed,
  sameFilters,
  withDays,
  withoutToken,
  type SearchFilters,
} from '../lib/searchFilters';
import type { MergedHit } from '../lib/searchMerge';
import { useSearchOverlay } from '../stores/searchOverlay';
import { useSearchSession } from '../stores/searchSession';

// The endpoint refuses more.
const MAX_TERMS = 200;
/** A pause this long in the typing searches by itself. */
const AUTO_SEARCH_MS = 600;
/** Fewer characters wait for Enter: they match too much to spend a request on. */
const AUTO_SEARCH_MIN = 3;

const targets = useAllTargets();
const mmAccounts = useAccounts();
const overlay = useSearchOverlay();
const {
  terms,
  filters,
  submitted,
  accounts,
  hits,
  bestFirst,
  hasBothKinds,
  alsoFound,
  isLoading,
  isLoadingOlder,
  canLoadOlder,
  failedAccounts,
  olderFailures,
  skippedAccounts,
  search,
  loadOlder,
  retry,
  reconcile,
} = useSearchSession();

const searchField = useTemplateRef<HTMLElement>('searchField');
const nameMatches = useTemplateRef<InstanceType<typeof NameMatches>>('nameMatches');
const ownMatches = useTemplateRef<InstanceType<typeof OwnMatches>>('ownMatches');
const filtersButton = useTemplateRef<HTMLElement>('filtersButton');
const retryButton = useTemplateRef<HTMLElement>('retryButton');
const olderButton = useTemplateRef<HTMLElement>('olderButton');
const hitList = useTemplateRef<HTMLElement>('hitList');
const endLine = useTemplateRef<HTMLElement>('endLine');

const filtersOpen = ref(false);
// Submitted before the account list arrived: searching no server would read as "no hits".
const waitingForAccounts = ref(false);
/** The last "Toon oudere treffers" added nothing, and there may be more. */
const olderBroughtNothing = ref(false);

const multiServer = computed(() => targets.value.accounts.length > 1);
const tokens = computed(() => filterTokens(filters.value));
const isSearching = computed(() => waitingForAccounts.value || isLoading.value);
const hasSearched = computed(() => submitted.value !== null || waitingForAccounts.value);

// A server can be unlinked, or another user logged in, while the results are held.
watch(
  () => mmAccounts.data.value?.accounts,
  (linked) => {
    if (linked) reconcile(linked.map((a) => a.id));
  },
  { immediate: true },
);

let autoSearch: number | undefined;

function runSearch(): void {
  window.clearTimeout(autoSearch);
  olderBroughtNothing.value = false;
  const connected = targets.value.accounts;
  if (connected.length === 0 && !targets.value.hasNoAccount) {
    waitingForAccounts.value = true;
    return;
  }
  waitingForAccounts.value = false;
  void search(connected);
}

watch(
  () => targets.value.accounts.length,
  (count) => {
    if (count > 0 && waitingForAccounts.value) runSearch();
  },
);

// The native input event comes out of the shadow root as well, without a value.
function readTerms(e: Event): void {
  const value = (e as CustomEvent<{ value?: unknown }>).detail?.value;
  if (typeof value === 'string') terms.value = value;
}

// The old results go, and focus with them when it was in there.
async function searchAfterPause(): Promise<void> {
  const hadFocus = !focusIsNowhere();
  runSearch();
  await nextTick();
  if (hadFocus && focusIsNowhere()) searchField.value?.focus();
}

function searchTyped(): void {
  const words = terms.value.trim();
  if (words === (submitted.value?.terms ?? '')) return;
  // An emptied field takes its results along at once.
  if (!words) runSearch();
  else if ([...words].length >= AUTO_SEARCH_MIN) {
    autoSearch = window.setTimeout(() => void searchAfterPause(), AUTO_SEARCH_MS);
  }
}

function onInput(e: Event): void {
  readTerms(e);
  window.clearTimeout(autoSearch);
  waitingForAccounts.value = false;
  searchTyped();
}

const needsEnter = computed(() => {
  const words = terms.value.trim();
  if (!words || waitingForAccounts.value || words === submitted.value?.terms) return false;
  return [...words].length < AUTO_SEARCH_MIN;
});
// Said at the first key, the line would flash by on the way to every longer word.
const saysNeedsEnter = ref(false);
let needsEnterPause: number | undefined;

watch(
  [needsEnter, terms],
  ([needs]) => {
    window.clearTimeout(needsEnterPause);
    if (!needs) saysNeedsEnter.value = false;
    else if (!saysNeedsEnter.value) {
      needsEnterPause = window.setTimeout(() => (saysNeedsEnter.value = true), AUTO_SEARCH_MS);
    }
  },
  { immediate: true },
);

// Enter out of habit, after the pause has searched already: the answer is on
// screen or on its way. A search that came back incomplete is asked again.
function isShown(): boolean {
  const s = submitted.value;
  if (!s || s.terms !== terms.value.trim()) return false;
  if (!sameFilters(s.filters, withDays(filters.value))) return false;
  const asked = new Set([
    ...accounts.value.map((a) => a.accountId),
    ...skippedAccounts.value.map((a) => a.id),
  ]);
  return (
    targets.value.accounts.every((a) => asked.has(a.id)) &&
    accounts.value.every((a) => a.status !== 'failed' && !a.searchUnavailable)
  );
}

function onSearch(e: Event): void {
  readTerms(e);
  if (!isShown()) runSearch();
}

onBeforeUnmount(() => {
  window.clearTimeout(autoSearch);
  window.clearTimeout(needsEnterPause);
});

function isPlainKey(e: KeyboardEvent): boolean {
  return !e.isComposing && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
}

function onSearchKeydown(e: KeyboardEvent): void {
  if (e.key !== 'ArrowDown' || !isPlainKey(e)) return;
  if (nameMatches.value?.focusFirst() || ownMatches.value?.focusFirst()) {
    e.preventDefault();
    return;
  }
  const firstHit = hitList.value?.querySelector<HTMLElement>(':scope > li');
  if (!firstHit) return;
  e.preventDefault();
  firstHit.focus();
}

function onHitKeydown(e: KeyboardEvent): void {
  if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || !isPlainKey(e)) return;
  const hit = e.target as HTMLElement;
  // From inside a hit the key belongs to what has focus there.
  if (hit.parentElement !== e.currentTarget) return;
  const next = e.key === 'ArrowDown' ? hit.nextElementSibling : hit.previousElementSibling;
  if (!next) return;
  e.preventDefault();
  (next as HTMLElement).focus();
}

function applyFilters(next: SearchFilters): void {
  filters.value = next;
  runSearch();
}

async function removeFilter(key: string): Promise<void> {
  filters.value = withoutToken(filters.value, key);
  if (hasSearched.value) runSearch();
  // The token is gone, and focus with it.
  await nextTick();
  filtersButton.value?.focus();
}

const filtersLabel = computed(() => {
  const count = tokens.value.length;
  return {
    text: count > 0 ? `Filters (${count})` : 'Filters',
    accessible: count > 0 ? `Filters, ${count} actief` : undefined,
  };
});

function labels(list: readonly { label: string }[]): string {
  return list.map((item) => item.label).join(', ');
}

function detailOf(error: unknown): unknown {
  return error instanceof ApiError ? (error.body as { detail?: unknown } | null)?.detail : undefined;
}

// A filter names a channel or a person the server no longer knows.
function isFilterGone(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status !== 404) return false;
  const detail = detailOf(error);
  return detail === 'channel not found' || detail === 'person not found';
}

// 401 while the token has just died, 404 once the account is marked expired:
// the server then no longer counts it as linked.
function needsRelink(error: unknown): boolean {
  if (isTokenExpired(error)) return true;
  return error instanceof ApiError && error.status === 404 && !isFilterGone(error);
}

// 502 and 503 say in Dutch what went wrong at Mattermost.
function serverDetail(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status < 500) return null;
  const detail = detailOf(error);
  return typeof detail === 'string' && detail ? detail : null;
}

function failureText(errors: readonly Error[]): string {
  if (errors.some((e) => isRateLimited(e))) {
    return 'Je zoekt te vaak achter elkaar. Probeer het over een minuut opnieuw.';
  }
  if (errors.every((e) => needsRelink(e))) {
    return 'Zoeken kan niet tot de Mattermost-koppeling is hersteld.';
  }
  if (errors.every((e) => isFilterGone(e))) {
    return 'Een kanaal of persoon uit je filters is niet meer te vinden. Haal dat filter weg en zoek opnieuw.';
  }
  if (errors.every((e) => e instanceof ApiError && e.status === 422)) {
    return 'Deze zoekopdracht kan niet worden uitgevoerd. Pas je zoekwoorden of filters aan.';
  }
  const details = new Set(errors.map((e) => serverDetail(e)));
  const [only] = details;
  if (details.size === 1 && only) return only;
  return 'Mattermost is niet bereikbaar.';
}

const allFailed = computed(
  () => accounts.value.length > 0 && failedAccounts.value.length === accounts.value.length,
);
const failureMessage = computed(() => failureText(failedAccounts.value.map((f) => f.error)));
const olderFailureMessage = computed(() => failureText(olderFailures.value.map((f) => f.error)));

function focusIsNowhere(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected;
}

// The button goes while the servers are asked again, and focus with it.
async function retryFailed(): Promise<void> {
  olderBroughtNothing.value = false;
  await Promise.all(failedAccounts.value.map((f) => retry(f.accountId)));
  await nextTick();
  if (!focusIsNowhere()) return;
  const firstHit = hitList.value?.querySelector<HTMLElement>(':scope > li');
  (firstHit ?? retryButton.value ?? searchField.value)?.focus();
}

const unavailable = computed(() =>
  accounts.value.filter((a) => a.status === 'done' && a.searchUnavailable),
);
const answered = computed(() =>
  accounts.value.filter((a) => a.status === 'done' && !a.searchUnavailable),
);
const restOfDaySkipped = computed(() => accounts.value.some((a) => a.skippedRestOfDay));
// The filters name a person on one server and a channel on another.
const noneAsked = computed(() => accounts.value.length === 0 && skippedAccounts.value.length > 0);

const showNoHits = computed(
  () => hits.value.length === 0 && !canLoadOlder.value && answered.value.length > 0,
);
// Not while a server is missing from the list: these would not be all of them.
const showEnd = computed(
  () =>
    hits.value.length > 0 &&
    !canLoadOlder.value &&
    failedAccounts.value.length === 0 &&
    unavailable.value.length === 0 &&
    !restOfDaySkipped.value,
);

// Also what a screen reader hears when the search is done.
const countText = computed(() => {
  if (isSearching.value) return '';
  if (noneAsked.value) return 'Niet gezocht, je filters sluiten elkaar uit';
  if (olderBroughtNothing.value) return 'Geen nieuwe treffers, er kunnen oudere zijn';
  const count = hits.value.length;
  if (count === 0 && canLoadOlder.value) return 'Nog geen treffers, er kunnen oudere zijn';
  if (count === 0) return showNoHits.value ? 'Geen treffers' : '';
  const found = count === 1 ? '1 treffer' : `${count} treffers`;
  return canLoadOlder.value ? `${found}, er kunnen oudere zijn` : found;
});

const currentUsers = computed(() => new Map(accounts.value.map((a) => [a.accountId, a.currentUser])));

// A Mattermost post id is only unique within its own server.
function hitKey(hit: MergedHit): string {
  return `${hit.accountId}-${hit.message.post_id}`;
}

/** The Mattermost link for one hit. Null while the account list loads. */
function permalinkOf(hit: MergedHit): string | null {
  const account = mmAccounts.data.value?.accounts.find((a) => a.id === hit.accountId);
  return postPermalink(account?.base_url, hit.channel?.team_name, hit.message.post_id);
}

// On the button still, or nowhere since the button went: not somewhere the reader chose.
function focusIsOnOlderButton(): boolean {
  return focusIsNowhere() || !!olderButton.value?.contains(document.activeElement);
}

// The button moves down or disappears, so focus goes on to the first hit it
// brought, or to the line that says there are no more.
async function showOlder(): Promise<void> {
  if (isLoadingOlder.value) return;
  olderBroughtNothing.value = false;
  const query = submitted.value;
  const before = new Set(hits.value.map(hitKey));
  await loadOlder();
  olderBroughtNothing.value =
    submitted.value === query &&
    hits.value.length === before.size &&
    canLoadOlder.value &&
    olderFailures.value.length === 0;
  await nextTick();
  if (!focusIsOnOlderButton()) return;
  const firstNew = hits.value.findIndex((hit) => !before.has(hitKey(hit)));
  const brought = hitList.value?.querySelectorAll<HTMLElement>(':scope > li')[firstNew];
  if (brought) brought.focus();
  else if (!canLoadOlder.value) {
    // No end line while a server or part of a day is missing.
    (endLine.value ?? hitList.value?.querySelector<HTMLElement>(':scope > li:last-of-type'))?.focus();
  }
}

const {
  isOpen: lightboxOpen,
  currentImage,
  position: lightboxPosition,
  openImages,
  next: lightboxNext,
  prev: lightboxPrev,
  close: closeLightbox,
} = useImageLightbox();

// "/" opens the list filter elsewhere. Here the page itself is the search.
watch(
  overlay.isOpen,
  (open) => {
    if (!open) return;
    overlay.close();
    void nextTick(() => searchField.value?.focus());
  },
  { immediate: true },
);

onMounted(() => {
  // On a phone the keyboard would cover the results. No scroll: coming back
  // from a channel returns to where the reader was.
  if (window.matchMedia('(pointer: fine)').matches) searchField.value?.focus({ preventScroll: true });
  // Words typed just before the page was left were never searched.
  searchTyped();
});
</script>

<template>
  <PageShell title="Zoeken">
    <nldd-title size="display-3">
      <h1 id="page-title">
        Zoeken
      </h1>
    </nldd-title>

    <nldd-container
      v-if="!targets.hasNoAccount"
      gap="16"
      padding-top="16"
    >
      <nldd-container
        layout="row"
        gap="8"
        vertical-alignment="center"
      >
        <nldd-search-field
          ref="searchField"
          placeholder="Zoek in je berichten"
          :maxlength="MAX_TERMS"
          :value="terms"
          @input="onInput"
          @search="onSearch"
          @keydown="onSearchKeydown"
        />
        <nldd-button
          ref="filtersButton"
          appearance="secondary"
          start-icon="filter"
          :text="filtersLabel.text"
          :accessible-label="filtersLabel.accessible"
          data-testid="search-filters-open"
          @click="filtersOpen = true"
        />
      </nldd-container>

      <nldd-container
        v-if="tokens.length > 0"
        layout="wrap"
        gap="8"
        vertical-alignment="center"
        list
        aria-label="Actieve filters"
        data-testid="search-filter-tokens"
      >
        <nldd-token
          v-for="token in tokens"
          :key="token.key"
          :text="token.label"
          control="dismiss"
          @dismiss="removeFilter(token.key)"
        />
      </nldd-container>

      <!-- Stays mounted, as a live region must. Empty it is out of the flow, or it would add a gap. -->
      <nldd-text
        :class="{ 'visually-hidden': !saysNeedsEnter }"
        role="status"
        data-testid="search-short-words"
      >
        <p>{{ saysNeedsEnter ? 'Op een woord van één of twee tekens zoek je met Enter.' : '' }}</p>
      </nldd-text>

      <NameMatches
        ref="nameMatches"
        :query="terms"
        :items="targets.items"
        :show-server="multiServer"
      />

      <!-- Waggle's own content has no person, channel or period to filter on. -->
      <OwnMatches
        ref="ownMatches"
        :query="isNarrowed(filters) ? '' : terms"
        :targets="targets.items"
        @focus-lost="searchField?.focus()"
      />

      <nldd-rich-text
        v-if="!hasSearched"
        data-testid="search-hint"
      >
        <p>
          {{ tokens.length > 0
            ? 'Je zoekt binnen de filters hierboven.'
            : 'Je zoekt in alle kanalen en gesprekken waar je lid van bent. Je notities, concepten en niet verzonden berichten in Waggle doen ook mee.' }}
          {{ filters.exactWords
            ? 'Mattermost zoekt op hele woorden.'
            : 'In Mattermost-berichten vind je ook andere vormen van een woord, zoals "vergaderingen" bij "vergadering".' }}
          Zo zoek je preciezer:
        </p>
        <ul>
          <li><code>"exacte zin"</code> vindt precies die woorden achter elkaar.</li>
          <li><code>-woord</code> laat berichten met dat woord weg.</li>
          <li><code>begin*</code> vindt elk woord dat zo begint.</li>
        </ul>
      </nldd-rich-text>

      <nldd-container
        v-else
        gap="12"
        data-testid="search-results"
      >
        <nldd-container gap="4">
          <nldd-title size="display-5">
            <h2>Berichten</h2>
          </nldd-title>
          <!-- Stays mounted: a live region only speaks when its text changes. -->
          <nldd-text
            size="sm"
            color="secondary"
            role="status"
            data-testid="search-count"
          >
            <p>{{ countText }}</p>
          </nldd-text>
        </nldd-container>

        <nldd-activity-indicator
          v-if="isSearching"
          show-text
          text="Zoeken..."
        />
        <template v-else>
          <nldd-text
            v-if="alsoFound.length > 0"
            size="sm"
            color="secondary"
            data-testid="search-also-found"
          >
            <p>Ook gevonden op: {{ alsoFound.join(', ') }}.</p>
          </nldd-text>

          <nldd-banner
            v-if="allFailed"
            variant="critical"
            :text="failureMessage"
            data-testid="search-failed"
          >
            <nldd-button
              ref="retryButton"
              slot="actions"
              appearance="secondary"
              text="Opnieuw proberen"
              @click="retryFailed"
            />
          </nldd-banner>
          <nldd-banner
            v-else-if="failedAccounts.length > 0"
            variant="warning"
            size="sm"
            :text="`Zoeken in ${labels(failedAccounts)} is niet gelukt. De andere account(s) worden wel getoond.`"
            :supporting-text="failureMessage"
            data-testid="search-partly-failed"
          >
            <nldd-button
              ref="retryButton"
              slot="actions"
              appearance="secondary"
              text="Opnieuw proberen"
              @click="retryFailed"
            />
          </nldd-banner>

          <nldd-banner
            v-if="unavailable.length > 0"
            variant="warning"
            :text="multiServer
              ? `Mattermost lijkt nu niet te zoeken op ${labels(unavailable)}.`
              : 'Mattermost lijkt nu niet te zoeken.'"
            supporting-text="De server geeft niets terug, ook niet op een zoekopdracht zonder zoekwoorden. Probeer het later opnieuw."
            data-testid="search-unavailable"
          />

          <nldd-inline-dialog
            v-if="noneAsked"
            text="Deze filters sluiten elkaar uit"
            supporting-text="De gekozen persoon en het gekozen kanaal staan op verschillende Mattermost-servers. Haal een van de twee filters weg."
            data-testid="search-none-asked"
          />
          <nldd-text
            v-else-if="skippedAccounts.length > 0"
            data-testid="search-skipped"
          >
            <p>
              Niet gezocht op {{ labels(skippedAccounts) }}: de gekozen persoon of het gekozen kanaal
              staat op een andere server.
            </p>
          </nldd-text>

          <nldd-banner
            v-if="restOfDaySkipped"
            variant="neutral"
            size="sm"
            text="Eén dag heeft meer treffers dan Mattermost in één keer geeft."
            supporting-text="Van die dag ontbreekt een deel. Verfijn je zoekopdracht voor die dag, bijvoorbeeld met een periode of een kanaal."
            data-testid="search-rest-of-day"
          />

          <nldd-switch-field
            v-if="hasBothKinds"
            label="Beste eerst"
            :checked="bestFirst || undefined"
            @change="bestFirst = $event.detail.checked"
          />

          <ul
            v-if="hits.length > 0"
            ref="hitList"
            :class="$style.hits"
            aria-label="Gevonden berichten"
            @keydown="onHitKeydown"
          >
            <SearchHit
              v-for="hit in hits"
              :key="hitKey(hit)"
              :hit="hit"
              :current-user="currentUsers.get(hit.accountId) ?? null"
              :show-server="multiServer"
              :permalink="permalinkOf(hit)"
              tabindex="-1"
              @open-images="openImages"
            />
          </ul>
          <nldd-inline-dialog
            v-else-if="showNoHits"
            text="Geen berichten gevonden"
            supporting-text="Mattermost zoekt op hele woorden. Met notar* vind je elk woord dat zo begint."
            data-testid="search-no-hits"
          />
          <nldd-text
            v-else-if="canLoadOlder"
            data-testid="search-none-yet"
          >
            <p>Nog geen treffers. Oudere berichten zijn nog niet doorzocht.</p>
          </nldd-text>

          <nldd-text
            v-if="olderFailures.length > 0 && !isLoadingOlder"
            role="alert"
            data-testid="search-older-failed"
          >
            <p>Oudere treffers laden is mislukt. {{ olderFailureMessage }}</p>
          </nldd-text>
          <!-- No `loading`: NLDD's hides the text behind a spinner, and the label says it. -->
          <nldd-button
            v-if="canLoadOlder"
            ref="olderButton"
            appearance="accent-transparent"
            width="full"
            start-icon="chevron-down-small"
            :text="isLoadingOlder ? 'Oudere treffers laden...' : 'Toon oudere treffers'"
            data-testid="search-older"
            @click="showOlder"
          />
          <nldd-text
            v-else-if="showEnd"
            ref="endLine"
            size="sm"
            color="secondary"
            horizontal-alignment="center"
            tabindex="-1"
            data-testid="search-end"
          >
            <p>Dit zijn alle treffers.</p>
          </nldd-text>
        </template>
      </nldd-container>
    </nldd-container>

    <SearchFiltersSheet
      :open="filtersOpen"
      :filters="filters"
      @update:filters="applyFilters"
      @close="filtersOpen = false"
    />

    <ImageLightbox
      v-if="lightboxOpen && currentImage"
      :src="currentImage.src"
      :alt="currentImage.alt"
      :position="lightboxPosition ?? undefined"
      :on-prev="lightboxPrev"
      :on-next="lightboxNext"
      :on-close="closeLightbox"
    />
  </PageShell>
</template>

<style module>
.hits {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-12);
  margin: 0;
  padding: 0;
  list-style: none;
}

.hits > li + li {
  padding-block-start: var(--primitives-space-12);
  border-block-start: 1px solid var(--semantics-dividers-color);
}
</style>

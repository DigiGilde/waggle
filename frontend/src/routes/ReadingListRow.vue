<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';

import { useCancelCleanup, usePatchCard, useSettings } from '../api/hooks';
import { useMmSourceMeta } from '../composables/useMmSourceMeta';
import { renderSafeMarkdown } from '../lib/markdown';
import { scheduleCleanupToast } from '../lib/cleanupToast';
import { mmSchemeFor } from '../lib/mmLinks';
import { formatRelative, formatUntil } from '../lib/timeFormat';
import type { Card } from '../types/api';
import BubbleMenuButton from '../components/cards/BubbleMenuButton.vue';
import CardShell from '../components/cards/CardShell.vue';
import { initials } from '../components/cards/cardViewUtils';
import MmSourceBreadcrumb from '../components/cards/MmSourceBreadcrumb.vue';

const props = defineProps<{
  card: Card;
  onOpen: () => void;
  posInSet?: number;
  setSize?: number;
}>();

const rowPatch = usePatchCard();
const cancelCleanup = useCancelCleanup();
const settings = useSettings();

const scheme = computed(() =>
  mmSchemeFor(settings.data.value?.open_links_in_desktop_app ?? false),
);
const isRead = computed(() => props.card.completed_at !== null);
const nowMs = Date.now();
const isBubbled = computed(() =>
  props.card.bubble_up_at
    ? new Date(props.card.bubble_up_at).getTime() > nowMs
    : false,
);
const expanded = ref(false);
const clamped = ref(false);
const bodyElRef = ref<HTMLElement | null>(null);

const meta = useMmSourceMeta(() => props.card, () => scheme.value);

// Smart clamp logic: measure how many visual lines the body takes at full
// height. <= 15 lines: show in full; > 15: clamp to 12 lines + "Read more".
function measureClamp() {
  const el = bodyElRef.value;
  if (!el) return;
  if (expanded.value) {
    el.style.maxHeight = 'none';
    clamped.value = false;
    return;
  }
  el.style.maxHeight = 'none';
  const fullHeight = el.scrollHeight;
  const lineHeight = parseFloat(getComputedStyle(el).lineHeight || '0');
  if (!lineHeight) return;
  const lines = fullHeight / lineHeight;
  if (lines > 15) {
    el.style.maxHeight = `${Math.round(12 * lineHeight)}px`;
    clamped.value = true;
  } else {
    el.style.maxHeight = 'none';
    clamped.value = false;
  }
}

onMounted(() => measureClamp());
watch([() => props.card.id, () => props.card.source_data, expanded], () => measureClamp());

function toggleRead(e: Event) {
  e.stopPropagation();
  const wasUnread = !isRead.value;
  rowPatch.mutate({
    id: props.card.id,
    completed_at: isRead.value ? null : new Date().toISOString(),
  });
  if (wasUnread && props.card.source === 'mattermost') {
    scheduleCleanupToast({
      card: props.card,
      message: 'Markeer als gelezen',
      cancel: (id: string) => cancelCleanup.mutateAsync(id),
    });
  }
}

function popBubble(e: Event) {
  e.stopPropagation();
  rowPatch.mutate({ id: props.card.id, bubble_up_at: null });
}

function toggleExpanded(e: Event) {
  e.stopPropagation();
  expanded.value = !expanded.value;
}

function handleRowClick(e: MouseEvent) {
  const target = e.target as HTMLElement;
  if (target.closest('a, button')) return;
  props.onOpen();
}

function onRowKey(e: KeyboardEvent) {
  if (e.key !== 'Enter') return;
  if (e.target !== e.currentTarget) return;
  e.preventDefault();
  props.onOpen();
}

const rowLabel = computed(
  () => `Leeslijst-item van ${meta.value.author || 'onbekend'} in ${meta.value.channel}`,
);
</script>

<template>
  <CardShell
    :class="isRead ? $style.rowRead : ''"
    :data-card-id="card.id"
    :tabindex="0"
    role="article"
    :aria-label="rowLabel"
    :aria-posinset="posInSet"
    :aria-setsize="setSize"
    @keydown="onRowKey"
    @click="handleRowClick"
  >
    <div :class="$style.rowCrumb">
        <span :class="[$style.sourceIcon, $style.sourceMM]" aria-hidden="true">M</span>
        <span :class="$style.rowCrumbItem">
          <MmSourceBreadcrumb :sd="meta.sd" :scheme="scheme" />
        </span>
        <div :class="$style.rowActions">
          <!-- Bubble-up cards: quick "back to Nog te lezen" (pops the bubble). -->
          <button
            v-if="isBubbled"
            type="button"
            :class="$style.rowAction"
            :disabled="rowPatch.isPending.value"
            title="Naar nog te lezen"
            aria-label="Naar nog te lezen"
            @click.stop="popBubble"
          >
            <nldd-icon name="rectangle-stack" size="sm" />
          </button>
          <button
            type="button"
            :class="$style.rowAction"
            :disabled="rowPatch.isPending.value"
            :title="isRead ? 'Naar nog te lezen' : 'Markeer als gelezen'"
            :aria-label="isRead ? 'Naar nog te lezen' : 'Markeer als gelezen'"
            @click.stop="toggleRead"
          >
            <nldd-icon v-if="isRead" name="rectangle-stack" size="sm" />
            <nldd-icon v-else name="check-mark" size="sm" />
          </button>
          <BubbleMenuButton :card="card" variant="icon" />
          <a
            v-if="meta.href"
            :href="meta.href"
            :target="scheme === 'https' ? '_blank' : undefined"
            :rel="scheme === 'https' ? 'noopener noreferrer' : undefined"
            :class="$style.rowAction"
            title="Open in Mattermost"
            aria-label="Open in Mattermost"
            @click.stop
          >
            <nldd-icon name="square-arrow-right-top" size="sm" />
          </a>
        </div>
      </div>
      <div :class="$style.rowMeta">
        <img
          v-if="meta.authorId"
          :class="$style.avatarImg"
          :src="`/api/mm/avatar/${meta.authorId}`"
          alt=""
          loading="lazy"
          @error="(e: Event) => {
            const img = e.currentTarget as HTMLImageElement;
            img.style.display = 'none';
            const fallback = img.nextElementSibling as HTMLElement | null;
            if (fallback) fallback.style.display = 'inline-flex';
          }"
        />
        <span
          :class="$style.avatar"
          aria-hidden="true"
          v-show="!meta.authorId"
        >
          {{ initials(meta.author) }}
        </span>
        <span v-if="meta.author" :class="$style.rowAuthor">{{ meta.author }}</span>
        <span v-if="meta.author" :class="$style.rowSep" aria-hidden="true">&middot;</span>
        <span :class="$style.rowDate">
          <template v-if="isBubbled && card.bubble_up_at">
            <nldd-icon name="moon" size="xs" aria-hidden="true" /> {{ formatUntil(card.bubble_up_at) }}
          </template>
          <template v-else>
            {{ formatRelative(meta.postedAt ?? card.updated_at) }}
          </template>
        </span>
      </div>

      <div
        ref="bodyElRef"
        :class="[$style.rowBody, $style.rowBodyMarkdown, expanded ? $style.rowBodyExpanded : $style.rowBodyClamped]"
        v-html="renderSafeMarkdown(meta.sd.message ?? '')"
      />

      <button
        v-if="clamped || expanded"
        type="button"
        :class="$style.rowMore"
        :aria-expanded="expanded"
        @click.stop="toggleExpanded"
      >
        {{ expanded ? 'Inklappen ↑' : 'Meer lezen ↓' }}
      </button>
  </CardShell>
</template>

<style module>
/* Outer card-shell (host, padding, gap, hover/focus) lives in CardShell.vue.
 * Only row-specific styling stays here. */

.rowRead { opacity: 0.6; }

.rowCrumb {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  font-size: var(--text-sm);
  color: var(--semantics-content-secondary-color);
}

.rowCrumbItem {
  font-weight: var(--font-weight-normal);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 14rem;
}

.rowMeta {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.rowCrumb .rowActions {
  margin-left: auto;
}

.avatarImg {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  object-fit: cover;
  flex-shrink: 0;
  background: var(--semantics-buttons-neutral-tinted-background-color);
}

.avatar {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-secondary-color);
  font-size: 9px;
  font-weight: var(--font-weight-bold);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.sourceIcon {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-sm);
  color: white;
  font-size: 11px;
  font-weight: var(--font-weight-bold);
  flex-shrink: 0;
}
.sourceMM { background: var(--color-source-mattermost); }

.rowSep {
  color: var(--semantics-content-secondary-color);
  font-size: var(--text-sm);
}

.rowAuthor {
  font-size: var(--text-sm);
  color: var(--semantics-content-color);
  font-weight: var(--font-weight-medium);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rowDate {
  font-size: var(--text-xs);
  color: var(--semantics-content-secondary-color);
  white-space: nowrap;
  flex-shrink: 0;
}

.rowActions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.rowAction {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  background: transparent;
  color: var(--semantics-content-secondary-color);
  border-radius: var(--radius-sm);
  cursor: pointer;
  text-decoration: none;
}
.rowAction:hover:not(:disabled) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-color);
}
.rowAction:disabled { opacity: 0.5; cursor: not-allowed; }

.rowBody {
  position: relative;
  font-size: var(--text-base);
  line-height: var(--line-height-normal);
  color: var(--semantics-content-color);
  word-wrap: break-word;
  overflow-wrap: anywhere;
}

.rowBodyClamped { overflow: hidden; }
.rowBodyExpanded { max-height: none; overflow: visible; }

.rowBodyMarkdown :global(p) { margin: 0 0 var(--space-2) 0; }
.rowBodyMarkdown :global(p:last-child) { margin-bottom: 0; }
.rowBodyMarkdown :global(strong) { font-weight: var(--font-weight-semibold); }
.rowBodyMarkdown :global(em) { font-style: italic; }
.rowBodyMarkdown :global(code) {
  font-family: var(--font-mono);
  font-size: 0.9em;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 1px 4px;
  border-radius: var(--radius-sm);
}
.rowBodyMarkdown :global(pre) {
  font-family: var(--font-mono);
  font-size: 0.85em;
  padding: var(--space-2) var(--space-3);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border-radius: var(--radius-sm);
  overflow-x: auto;
  margin: 0 0 var(--space-2) 0;
}
.rowBodyMarkdown :global(a) { color: var(--semantics-links-color); text-decoration: underline; }
.rowBodyMarkdown :global(ul),
.rowBodyMarkdown :global(ol) { padding-left: var(--space-5); margin: 0 0 var(--space-2) 0; }
.rowBodyMarkdown :global(li) { margin-bottom: 2px; }
.rowBodyMarkdown :global(blockquote) {
  border-left: 3px solid var(--semantics-dividers-color);
  padding-left: var(--space-3);
  color: var(--semantics-content-secondary-color);
  margin: 0 0 var(--space-2) 0;
}
.rowBodyMarkdown :global(h1),
.rowBodyMarkdown :global(h2),
.rowBodyMarkdown :global(h3),
.rowBodyMarkdown :global(h4) {
  font-size: var(--text-base);
  font-weight: var(--font-weight-semibold);
  margin: 0 0 var(--space-1) 0;
}

.rowMore {
  align-self: center;
  background: var(--semantics-surfaces-tinted-background-color);
  border: 1px solid var(--semantics-dividers-color);
  padding: var(--space-1) var(--space-4);
  font-size: var(--text-sm);
  font-weight: var(--font-weight-medium);
  color: var(--semantics-content-color);
  cursor: pointer;
  border-radius: var(--radius-md);
  margin-top: var(--space-2);
}
.rowMore:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-links-color);
}

@media (max-width: 700px) {
  .rowSep { display: none; }
}

@media (max-width: 640px) {
  .rowCrumbItem { max-width: 140px; }
}

@media (max-width: 480px) {
  .rowActions { gap: 0; }
  .sourceIcon { width: 20px; height: 20px; font-size: 10px; }
}
</style>

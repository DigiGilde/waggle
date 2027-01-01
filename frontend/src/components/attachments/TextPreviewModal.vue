<!--
  Text-attachment preview: markdown rendered, everything else as source.

  No iframe and no CSP exception, unlike HtmlPreviewModal: the content is
  fetched as a *string* and never becomes a document with an origin. Markdown
  goes through renderSafeMarkdown() (marked + DOMPurify), the same pipeline as
  every Mattermost message body; the source view is a read-only CodeMirror
  (nldd-code-viewer), which never interprets what it shows.
-->
<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';

import { importQuietly } from '../../lib/staleBundle';
import { formatFileSize } from '../cards/cardViewUtils';
import Modal from '../Modal.vue';
import PreviewHeader from './PreviewHeader.vue';
import {
  MAX_AUTO_PREVIEW_BYTES,
  MAX_RENDER_BYTES,
  type TextPreviewKind,
  isPartialResponse,
  truncateForPreview,
} from './textPreview';
import SafeMarkdown from '../SafeMarkdown.vue';

const props = defineProps<{
  fileId: string;
  accountId?: string | null;
  filename?: string;
  kind: TextPreviewKind;
  language: string;
  size?: number | null;
  onClose: () => void;
}>();

const baseUrl = computed(() => `/api/mm/file/${props.fileId}?account_id=${props.accountId ?? ''}`);
const downloadUrl = computed(() => `${baseUrl.value}&disposition=attachment`);
const name = computed(() => props.filename || 'bijlage');

const content = ref('');
const truncated = ref(false);
const failed = ref(false);
const loading = ref(false);

type View = 'rendered' | 'source';
const view = ref<View>(props.kind === 'markdown' ? 'rendered' : 'source');

// Not in main.ts: it brings CodeMirror along.
const codeViewer = ref<'idle' | 'loading' | 'ready' | 'failed'>('idle');
watch(
  view,
  async (shown) => {
    if (shown !== 'source' || codeViewer.value === 'loading' || codeViewer.value === 'ready') return;
    codeViewer.value = 'loading';
    const loaded = await importQuietly(() => import('@nldd/design-system/code-viewer'));
    codeViewer.value = loaded ? 'ready' : 'failed';
  },
  { immediate: true },
);

// A big file is not loaded unasked, so the card can promise a preview for every
// text attachment and the size becomes something the user reads rather than a
// silent rule. Asking needs a size; without one the render cap is the guard.
const asking = ref((props.size ?? 0) > MAX_AUTO_PREVIEW_BYTES);
const sizeLabel = computed(() => formatFileSize(props.size));
// Beyond the render ceiling only the beginning can be shown, so the question and
// its button say that instead of promising the whole file.
const beginOnly = computed(() => (props.size ?? 0) > MAX_RENDER_BYTES);
const askingText = computed(() =>
  beginOnly.value
    ? `We kunnen het begin tonen (${formatFileSize(MAX_RENDER_BYTES)}). Download het bestand voor het geheel.`
    : 'Tonen kan even duren. Je kunt het ook downloaden en in je eigen editor openen.',
);

async function load() {
  loading.value = true;
  try {
    // Range caps the transfer, not just the render: the proxy forwards it
    // upstream, so a 100 MB log never crosses the wire to show 5 MB of it.
    const res = await fetch(baseUrl.value, {
      credentials: 'same-origin',
      headers: { Range: `bytes=0-${MAX_RENDER_BYTES - 1}` },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const partial = isPartialResponse(res.headers.get('content-range'));
    const capped = truncateForPreview(
      await res.text(),
      props.size && props.size > MAX_AUTO_PREVIEW_BYTES ? MAX_RENDER_BYTES : MAX_AUTO_PREVIEW_BYTES,
    );
    content.value = capped.text;
    truncated.value = capped.truncated || partial;
  } catch {
    failed.value = true;
  } finally {
    loading.value = false;
  }
}

function showAnyway() {
  asking.value = false;
  void load();
}

onMounted(() => {
  if (!asking.value) void load();
});

function onViewChange(e: Event) {
  const value = (e as CustomEvent<{ value?: string }>).detail?.value;
  if (value === 'rendered' || value === 'source') view.value = value;
}
</script>

<template>
  <Modal
    size="lg"
    close-size="md"
    :accessible-label="`Voorvertoning ${name}`"
    @close="onClose"
  >
    <template #header>
      <PreviewHeader :name="name">
        <nldd-toolbar-item slot="end">
          <nldd-segmented-control
            v-if="kind === 'markdown' && !asking"
            width="fit-content"
            accessible-label="Weergave van de bijlage"
            :value="view"
            @change="onViewChange"
          >
            <!-- No `selected` here: the group derives it from its own `value`,
                 and a `false` binding would land as selected="false", which NLDD
                 reads with hasAttribute(). -->
            <nldd-segmented-control-item
              value="rendered"
              text="Weergave"
            />
            <nldd-segmented-control-item
              value="source"
              text="Broncode"
            />
          </nldd-segmented-control>
          <nldd-menu-item
            v-if="kind === 'markdown' && !asking"
            slot="overflow"
            type="radio"
            value="rendered"
            text="Weergave"
            :selected="view === 'rendered' || undefined"
            @select="view = 'rendered'"
          />
          <nldd-menu-item
            v-if="kind === 'markdown' && !asking"
            slot="overflow"
            type="radio"
            value="source"
            text="Broncode"
            :selected="view === 'source' || undefined"
            @select="view = 'source'"
          />
        </nldd-toolbar-item>
        <nldd-toolbar-item slot="end">
          <!-- Hidden while asking: the banner below carries the download as one
               half of the choice, and two identical buttons is noise. -->
          <nldd-button
            v-if="!asking"
            appearance="neutral-transparent"
            start-icon="download"
            text="Download"
            :href="downloadUrl"
          />
          <nldd-menu-item
            v-if="!asking"
            slot="overflow"
            icon="download"
            text="Download"
            :href="downloadUrl"
          />
        </nldd-toolbar-item>
      </PreviewHeader>
    </template>

    <nldd-banner
      v-if="asking"
      variant="warning"
      :text="`Groot bestand (${sizeLabel})`"
      :supporting-text="askingText"
    >
      <nldd-button
        slot="actions"
        appearance="secondary"
        :text="beginOnly ? 'Begin tonen' : 'Toch tonen'"
        @click="showAnyway"
      />
      <nldd-button
        slot="actions"
        appearance="neutral-tinted"
        start-icon="download"
        text="Download"
        :href="downloadUrl"
      />
    </nldd-banner>
    <!-- show-text, not a flex row of our own: the component draws the circle
         with the label under it and owns the role="status" region. -->
    <nldd-activity-indicator
      v-else-if="loading || (view === 'source' && codeViewer === 'loading')"
      show-text
      text="Bijlage laden..."
    />
    <nldd-banner
      v-else-if="failed"
      variant="critical"
      text="Kon de bijlage niet laden"
      supporting-text="Controleer je Mattermost-koppeling en probeer het opnieuw, of download het bestand."
    />
    <!-- A stack rather than bare siblings: the banner and the content need a gap
         between them, and nldd-container is the primitive for that. -->
    <nldd-container
      v-else
      layout="stack"
      gap="16"
    >
      <nldd-banner
        v-if="truncated"
        variant="warning"
        size="sm"
        text="Alleen het begin van dit bestand"
        supporting-text="De bijlage is te groot om helemaal te tonen. Download het bestand voor de rest."
      />
      <SafeMarkdown
        v-if="view === 'rendered'"
        class="wg-prose"
        :source="content"
      />
      <nldd-banner
        v-else-if="codeViewer === 'failed'"
        variant="critical"
        text="Kon de broncode niet tonen"
        supporting-text="Probeer het opnieuw of download het bestand."
      />
      <nldd-code-viewer
        v-else
        appearance="simple"
        wrap
        :language="language"
      >{{ content }}</nldd-code-viewer>
    </nldd-container>
  </Modal>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';

import { useAccounts, useMe } from '../api/hooks';
import { useUnread } from '../api/unread';
import { useHint } from '../composables/useHint';
import { splitUnreadByPage } from '../lib/unreadPages';
import PageShell from '../components/PageShell.vue';
import TopNav from '../components/topnav/TopNav.vue';
import UnreadListView from '../components/postvak/UnreadListView.vue';
import Hint from '../components/hints/Hint.vue';
import SkipTourButton from '../components/hints/SkipTourButton.vue';

const unread = useUnread();
const rows = computed(() => splitUnreadByPage(unread.value.rows).postvak);

const me = useMe();
const accounts = useAccounts();
const tour = useHint('hint.postvak-tour.v1');
// 1=intro, 2=open a row, 3=tot hier gelezen.
const LAST_STEP = 3;
const tourStep = ref(1);

// Same wait as the task-list tour: a coach-mark is anchored to a live element,
// and the banners App.vue renders above the router view would otherwise drag
// the open bubble down once they land.
const layersSettled = computed(() => !me.isPending.value && !accounts.isPending.value);
// A tour about rows needs rows to point at - an empty Postvak has nothing to teach.
const hasRows = computed(() => rows.value.length > 0);
const tourRunning = computed(() => tour.active.value && hasRows.value && layersSettled.value);

const stepShown = ref(true);
const stepVisible = computed(() => tourRunning.value && stepShown.value);
const introHintActive = computed(() => stepVisible.value && tourStep.value === 1);
const rowHintActive = computed(() => stepVisible.value && tourStep.value === 2);
const doneHintActive = computed(() => stepVisible.value && tourStep.value === 3);

function endTour() {
  tour.dismiss();
}

function advance() {
  if (tourStep.value >= LAST_STEP) return endTour();
  tourStep.value += 1;
}

// Same recovery as the task-list tour: NLDD reports a click beside the callout
// as 'ignored', which must not end the tour - only its own close button does.
function onStepClose(reason: string) {
  if (!tourRunning.value) return;
  if (reason === 'ignored') {
    stepShown.value = false;
    requestAnimationFrame(() => {
      stepShown.value = true;
    });
    return;
  }
  advance();
}
</script>

<template>
  <PageShell>
    <template #nav>
      <TopNav :show-search="false" />
    </template>
    <SkipTourButton
      v-if="tourRunning"
      @skip="endTour"
    />
    <Hint
      :active="introHintActive"
      text="Postvak"
      :supporting-text="`Hier staan al je ongelezen Mattermost-berichten.\nKanalen die je in Mattermost hebt gedempt komen in Meelezen, en elk kanaal kun je daar zelf naartoe verplaatsen met het menu op de rij.`"
      placement="bottom"
      @close="onStepClose"
    >
      <nldd-title
        size="display-3"
        class="page-column"
      >
        <h1>Postvak</h1>
      </nldd-title>
    </Hint>

    <UnreadListView
      :unread="unread"
      :rows="rows"
      empty-text="Alles gelezen"
      empty-supporting-text="Hier is niks te doen."
      accessible-label="Postvak"
      :row-hint-active="rowHintActive"
      :done-hint-active="doneHintActive"
      @row-hint-close="onStepClose"
      @done-hint-close="onStepClose"
    />
  </PageShell>
</template>

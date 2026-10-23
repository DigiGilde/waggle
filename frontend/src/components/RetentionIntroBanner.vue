<script setup lang="ts">
import { computed } from 'vue';

import { usePutSettings, useSettings } from '../api/hooks';
import { useHint } from '../composables/useHint';

const HINT_KEY = 'hint.retention.v1';

const settings = useSettings();
const putSettings = usePutSettings();
const hint = useHint(HINT_KEY);

const bothOff = computed(() => {
  const s = settings.data.value;
  if (!s) return false;
  return (
    s.retention_finished_posts_days === null &&
    s.retention_completed_cards_days === null
  );
});

const show = computed(() => hint.active.value && bothOff.value);

function enable() {
  // Dismiss only after the settings write lands: a failed PUT with a
  // successful hints-seen POST would hide the banner forever with cleanup
  // still off.
  putSettings.mutate(
    {
      retention_finished_posts_days: 90,
      retention_completed_cards_days: 90,
    },
    { onSuccess: () => hint.dismiss() },
  );
}
</script>

<template>
  <div
    v-if="show"
    :class="['page-column', $style.wrap]"
  >
    <nldd-banner
      data-test="retention-intro"
      variant="accent"
      text="Nieuw: Waggle kan zelf opruimen"
      supporting-text="Je berichten staan al in Mattermost, dus Waggle hoeft afgehandelde en voltooide berichten niet te blijven bewaren. Dat scheelt opslag en energie. Stel daarom in dat Waggle je berichten automatisch opruimt. Concepten en notities blijven trouwens altijd staan."
      :heading-level="2"
    >
      <nldd-button
        slot="actions"
        data-test="retention-enable"
        appearance="primary"
        text="Ruim berichten op na 90 dagen"
        @click="enable"
      />
      <nldd-button
        slot="actions"
        data-test="retention-dismiss"
        appearance="secondary"
        text="Sluit dit bericht"
        @click="hint.dismiss()"
      />
    </nldd-banner>
  </div>
</template>

<style module>
.wrap {
  padding-block: var(--primitives-space-16) var(--primitives-space-8);
}
</style>

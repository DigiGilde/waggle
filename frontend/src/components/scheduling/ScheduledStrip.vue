<!--
  Strip rendered above the composer in CardView modal. Shows the
  posts of THIS card that still have to go out, with inline actions per row.

  Hidden when no scheduled posts exist (no visual noise). Not a dialog itself -
  it renders inline inside the CardView modal, so no focus-trap here.
-->
<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  useCancelScheduled,
  useScheduledPostsForCard,
  useSendNow,
} from '../../api/outgoingPosts';
import { useNow } from '../../composables/useNow';
import { scheduleLine } from '../../lib/scheduledTime';
import { sendProgressNote } from '../../lib/sendProgress';
import type { ScheduledPost } from '../../types/api';
import ExpandableMessage from './ExpandableMessage.vue';
import ScheduledPostEditDialog from './ScheduledPostEditDialog.vue';
import WaitingPostActions from './WaitingPostActions.vue';

export interface ScheduledStripProps {
  cardId: string;
}

const props = defineProps<ScheduledStripProps>();

const { data } = useScheduledPostsForCard(props.cardId);
const cancel = useCancelScheduled();
const sendNow = useSendNow();
const now = useNow();

const items = computed(() => data.value?.items ?? []);
const editing = ref<ScheduledPost | null>(null);
</script>

<template>
  <nldd-container
    v-if="items.length > 0"
    padding="8"
    data-testid="scheduled-strip"
  >
    <nldd-text
      size="sm"
      weight="bold"
      text="Wacht op verzending"
    />
    <nldd-spacer size="8" />
    <nldd-list
      type="form"
      appearance="box-tinted"
      accessible-label="Wacht op verzending"
    >
      <nldd-list-item
        v-for="p in items"
        :key="p.id"
        :data-state="p.state"
      >
        <nldd-cell width="full">
          <nldd-container gap="4">
            <nldd-text
              v-if="p.scheduled_at"
              size="sm"
              color="secondary"
              :text="scheduleLine(p)"
            />
            <ExpandableMessage
              v-if="p.content.trim()"
              :source="p.content"
              :account-id="p.account_id"
              :lines="1"
            />
            <nldd-text v-else>
              <p><em>(leeg bericht)</em></p>
            </nldd-text>
            <nldd-text
              v-if="sendProgressNote(p, now)"
              data-test="send-progress"
              :text="sendProgressNote(p, now) ?? undefined"
            />
            <nldd-text
              v-else-if="p.state === 'sending'"
              size="sm"
              color="secondary"
              text="Wordt nu verzonden..."
            />
            <WaitingPostActions
              v-if="p.state === 'scheduled'"
              @edit="editing = p"
              @send-now="sendNow.mutate(p.id)"
              @cancel="cancel.mutate(p.id)"
            />
          </nldd-container>
        </nldd-cell>
      </nldd-list-item>
    </nldd-list>
    <ScheduledPostEditDialog
      v-if="editing"
      :post="editing"
      :on-close="() => (editing = null)"
    />
  </nldd-container>
</template>

import { ref } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import type { Card } from '../../types/api';

const patchMutate = vi.fn();

vi.mock('../../api/hooks', () => ({
  usePatchCard: () => ({ mutate: patchMutate, isPending: ref(false) }),
  useCancelCleanup: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock('../../lib/cleanupToast', () => ({ scheduleCleanupToast: vi.fn() }));

vi.mock('./BubbleMenuButton.vue', () => ({
  default: { name: 'BubbleMenuButton', template: '<div />' },
}));

import CardActions from './CardActions.vue';

const mkCard = (o: Partial<Card> = {}): Card =>
  ({
    id: 'c1',
    track: 'inbox',
    source: 'mattermost',
    completed_at: null,
    started_at: null,
    bubble_up_at: null,
    viewed_at: '2026-06-29T10:00:00Z',
    ...o,
  }) as Card;

function mountActions(card: Card, onCompleted = vi.fn()) {
  const w = mount(CardActions, {
    props: {
      card,
      showNotes: false,
      onToggleNotes: vi.fn(),
      onCompleted,
    },
    global: { config: { compilerOptions: { isCustomElement: (t: string) => t.startsWith('nldd-') } } },
  });
  return { w, onCompleted };
}

function clickByText(w: ReturnType<typeof mount>, text: string) {
  const btn = w.findAll('button').find((b) => b.text() === text);
  if (!btn) throw new Error(`button "${text}" not found`);
  return btn.trigger('click');
}

beforeEach(() => {
  patchMutate.mockClear();
});

describe('CardActions onCompleted', () => {
  it('calls onCompleted when an inbox card is marked Voltooid', async () => {
    const { w, onCompleted } = mountActions(mkCard());
    await clickByText(w, 'Voltooid');
    expect(patchMutate).toHaveBeenCalled();
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });

  it('calls onCompleted when a reading-list card is marked Gelezen', async () => {
    const { w, onCompleted } = mountActions(mkCard({ track: 'reading_list' }));
    await clickByText(w, 'Gelezen');
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });

  it('does not call onCompleted for non-completing stages (Doe nu)', async () => {
    const { w, onCompleted } = mountActions(mkCard());
    await clickByText(w, 'Doe nu');
    expect(patchMutate).toHaveBeenCalled();
    expect(onCompleted).not.toHaveBeenCalled();
  });
});

describe('CardActions channel-context toggle', () => {
  // The toggle lives in CardDetailsModal now, directly above "Antwoord in
  // thread" - this guards against it drifting back into the action row.
  it('is never rendered here', () => {
    const { w } = mountActions(mkCard());
    expect(w.findAll('button').map((b) => b.text())).not.toContain(
      'Toon eerdere en latere berichten',
    );
  });
});

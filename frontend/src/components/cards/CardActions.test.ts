import { ref } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import type { Card } from '../../types/api';
import { _resetStatusNotificationForTests, undoLatest } from '../../lib/statusNotification';
import { _resetNotificationsForTests, useNotificationList } from '../notifications';

const patchMutate = vi.fn();

vi.mock('../../api/hooks', () => ({
  usePatchCard: () => ({ mutate: patchMutate, isPending: ref(false) }),
  useCancelCleanup: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock('../../lib/cleanupNotification', () => ({ scheduleCleanupNotification: vi.fn() }));

const { bubbleOpen } = vi.hoisted(() => ({ bubbleOpen: vi.fn() }));
vi.mock('./BubbleMenuButton.vue', () => ({
  default: {
    name: 'BubbleMenuButton',
    template: '<div />',
    emits: ['confirmed', 'cancelled'],
    methods: { open: bubbleOpen },
  },
}));

import CardActions from './CardActions.vue';

const mkCard = (o: Partial<Card> = {}): Card =>
  ({
    id: 'c1',
    track: 'todo',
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

describe('CardActions current status', () => {
  const done = '2026-06-29T10:00:00Z';

  function statusButtons(w: ReturnType<typeof mount>) {
    return w.findAll('button').filter((b) => !/notities|Verplaats/.test(b.text()));
  }

  it.each([
    [mkCard({ started_at: done }), 'Doe nu'],
    [mkCard(), 'Backlog'],
    [mkCard({ completed_at: done }), 'Voltooid'],
    [mkCard({ track: 'reading_list' }), 'Ongelezen'],
    [mkCard({ track: 'reading_list', completed_at: done }), 'Gelezen'],
  ])('marks only the current status "%s" as current and keeps it focusable', (card, label) => {
    const { w } = mountActions(card);
    const current = statusButtons(w).filter((b) => b.attributes('aria-current') === 'true');
    expect(current.map((b) => b.text())).toEqual([label]);
    expect(current[0].attributes('aria-disabled')).toBe('true');
    expect(current[0].attributes('disabled')).toBeUndefined();
    for (const b of statusButtons(w)) {
      if (b.text() !== label) expect(b.attributes('aria-disabled')).toBeUndefined();
    }
  });

  it('does nothing when the current status is clicked', async () => {
    const { w, onCompleted } = mountActions(mkCard({ completed_at: done }));
    await clickByText(w, 'Voltooid');
    expect(patchMutate).not.toHaveBeenCalled();
    expect(onCompleted).not.toHaveBeenCalled();
    await clickByText(w, 'Backlog');
    expect(patchMutate).toHaveBeenCalledTimes(1);
  });
});

describe('CardActions notes toggle', () => {
  // The label already says what a click does; aria-pressed would contradict it.
  it.each([
    [false, 'Toon mijn notities', 'false'],
    [true, 'Verberg mijn notities', 'true'],
  ])('with showNotes=%s reads "%s", expanded=%s, never pressed', (showNotes, label, expanded) => {
    const w = mount(CardActions, {
      props: { card: mkCard(), showNotes, onToggleNotes: vi.fn() },
      global: { config: { compilerOptions: { isCustomElement: (t: string) => t.startsWith('nldd-') } } },
    });
    const btn = w.findAll('button').find((b) => b.text() === label);
    expect(btn).toBeDefined();
    expect(btn!.attributes('aria-expanded')).toBe(expanded);
    expect(btn!.attributes('aria-pressed')).toBeUndefined();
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

// The keyboard-facing exposed methods CardDetailsModal calls for v/l/d/w/b.
// Each wraps the same mutation as the matching button (setStage/
// setReadingStage/moveToReadingList/returnToTodo) - these tests exercise
// the added undo notification and the guard that mirrors the button's own disabled
// state, using the real statusNotification/notification modules (like CardRow.test.ts)
// rather than a mock, so undoLatest is exercised for real.
describe('CardActions keyboard shortcuts', () => {
  beforeEach(() => {
    bubbleOpen.mockClear();
  });

  afterEach(() => {
    _resetStatusNotificationForTests();
    _resetNotificationsForTests();
  });

  it('runComplete completes a todo card without calling onCompleted', () => {
    const { w, onCompleted } = mountActions(mkCard());
    const ok = (w.vm as unknown as { runComplete: () => boolean }).runComplete();
    expect(ok).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1' }));
    expect(onCompleted).not.toHaveBeenCalled();
  });

  it('runComplete is a no-op on an already-completed card', () => {
    const { w, onCompleted } = mountActions(mkCard({ completed_at: '2026-04-27T00:00:00Z' }));
    const ok = (w.vm as unknown as { runComplete: () => boolean }).runComplete();
    expect(ok).toBe(false);
    expect(patchMutate).not.toHaveBeenCalled();
    expect(onCompleted).not.toHaveBeenCalled();
  });

  it('runBacklog shows a "Naar backlog" notification whose undo restores the prior stage', () => {
    const card = mkCard({ started_at: '2026-04-27T00:00:00Z', viewed_at: '2026-04-27T00:00:00Z' });
    const { w } = mountActions(card);
    const ok = (w.vm as unknown as { runBacklog: () => boolean }).runBacklog();
    expect(ok).toBe(true);
    const notifications = useNotificationList().value;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ message: 'Naar backlog', actionLabel: 'Ongedaan maken' });

    patchMutate.mockClear();
    expect(undoLatest()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({
      id: 'c1', started_at: '2026-04-27T00:00:00Z', completed_at: null, bubble_up_at: null,
    });
  });

  it('runBacklog is a no-op for a reading-list card (todo only)', () => {
    const { w } = mountActions(mkCard({ track: 'reading_list' }));
    const ok = (w.vm as unknown as { runBacklog: () => boolean }).runBacklog();
    expect(ok).toBe(false);
    expect(patchMutate).not.toHaveBeenCalled();
    expect(useNotificationList().value).toHaveLength(0);
  });

  it('runDoeNu shows a "Naar doe nu" notification whose undo restores the prior stage', () => {
    const { w } = mountActions(mkCard({ viewed_at: null }));
    const ok = (w.vm as unknown as { runDoeNu: () => boolean }).runDoeNu();
    expect(ok).toBe(true);
    const notifications = useNotificationList().value;
    expect(notifications[0]).toMatchObject({ message: 'Naar doe nu', actionLabel: 'Ongedaan maken' });

    patchMutate.mockClear();
    expect(undoLatest()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({
      id: 'c1', started_at: null, completed_at: null, bubble_up_at: null,
    });
  });

  it('runDoeNu mirrors the "Ongelezen" button on a reading-list card (read -> unread)', () => {
    const { w } = mountActions(mkCard({ track: 'reading_list', completed_at: '2026-04-27T00:00:00Z' }));
    const ok = (w.vm as unknown as { runDoeNu: () => boolean }).runDoeNu();
    expect(ok).toBe(true);
    const notifications = useNotificationList().value;
    expect(notifications[0]).toMatchObject({ message: 'Naar nog te lezen', actionLabel: 'Ongedaan maken' });

    patchMutate.mockClear();
    expect(undoLatest()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({ id: 'c1', completed_at: '2026-04-27T00:00:00Z' });
  });

  it('runDoeNu is a no-op for a reading-list card that is already unread', () => {
    const { w } = mountActions(mkCard({ track: 'reading_list', completed_at: null }));
    const ok = (w.vm as unknown as { runDoeNu: () => boolean }).runDoeNu();
    expect(ok).toBe(false);
    expect(patchMutate).not.toHaveBeenCalled();
  });

  it('runSwitchTrack (todo -> reading list) shows a "Naar leeslijst" notification whose undo restores track/started_at/completed_at', () => {
    const card = mkCard({ started_at: '2026-04-27T00:00:00Z' });
    const { w } = mountActions(card);
    const ok = (w.vm as unknown as { runSwitchTrack: () => boolean }).runSwitchTrack();
    expect(ok).toBe(true);
    const notifications = useNotificationList().value;
    expect(notifications[0]).toMatchObject({ message: 'Naar leeslijst', actionLabel: 'Ongedaan maken' });

    patchMutate.mockClear();
    expect(undoLatest()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({
      id: 'c1', track: 'todo', started_at: '2026-04-27T00:00:00Z', completed_at: null,
    });
  });

  it('runSwitchTrack (reading list -> todo) shows a "Naar Nog te doen" notification', () => {
    const { w } = mountActions(mkCard({ track: 'reading_list' }));
    const ok = (w.vm as unknown as { runSwitchTrack: () => boolean }).runSwitchTrack();
    expect(ok).toBe(true);
    expect(useNotificationList().value[0]).toMatchObject({ message: 'Naar Nog te doen' });
  });

  it('runOpenBubble opens the popover and the confirm callback fires (with an undo notification) once a time is selected', async () => {
    const { w } = mountActions(mkCard());
    const onConfirmed = vi.fn();
    const ok = (w.vm as unknown as { runOpenBubble: (cb: () => void) => boolean }).runOpenBubble(onConfirmed);
    expect(ok).toBe(true);
    expect(bubbleOpen).toHaveBeenCalledTimes(1);
    expect(onConfirmed).not.toHaveBeenCalled();

    await w.findComponent({ name: 'BubbleMenuButton' }).vm.$emit('confirmed', '2026-05-01T08:00:00Z');

    expect(onConfirmed).toHaveBeenCalledTimes(1);
    const notifications = useNotificationList().value;
    expect(notifications[0]).toMatchObject({ message: 'Bubble up ingepland', actionLabel: 'Ongedaan maken' });
  });

  // CardActions is not keyed on card.id (CardDetailsModal reuses it across a
  // j/k step). These simulate that: run the action on card A, step the
  // component's props to card B, then undo - it must still target A.
  it('runBacklog undo targets the original card after the modal steps to another one', async () => {
    const cardA = mkCard({ id: 'a', started_at: '2026-04-27T00:00:00Z', viewed_at: '2026-04-27T00:00:00Z' });
    const { w } = mountActions(cardA);
    const ok = (w.vm as unknown as { runBacklog: () => boolean }).runBacklog();
    expect(ok).toBe(true);

    const cardB = mkCard({ id: 'b', started_at: null, viewed_at: '2026-04-27T00:00:00Z' });
    await w.setProps({ card: cardB });

    patchMutate.mockClear();
    expect(undoLatest()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({
      id: 'a', started_at: '2026-04-27T00:00:00Z', completed_at: null, bubble_up_at: null,
    });
  });

  it('runSwitchTrack undo targets the original card after the modal steps to another one', async () => {
    const cardA = mkCard({ id: 'a', started_at: '2026-04-27T00:00:00Z' });
    const { w } = mountActions(cardA);
    const ok = (w.vm as unknown as { runSwitchTrack: () => boolean }).runSwitchTrack();
    expect(ok).toBe(true);

    const cardB = mkCard({ id: 'b', track: 'reading_list' });
    await w.setProps({ card: cardB });

    patchMutate.mockClear();
    expect(undoLatest()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({
      id: 'a', track: 'todo', started_at: '2026-04-27T00:00:00Z', completed_at: null,
    });
  });

  it('runOpenBubble undo targets the original card after the modal steps to another one', async () => {
    const cardA = mkCard({ id: 'a' });
    const { w } = mountActions(cardA);
    (w.vm as unknown as { runOpenBubble: (cb: () => void) => boolean }).runOpenBubble(vi.fn());
    await w.findComponent({ name: 'BubbleMenuButton' }).vm.$emit('confirmed', '2026-05-01T08:00:00Z');

    const cardB = mkCard({ id: 'b' });
    await w.setProps({ card: cardB });

    patchMutate.mockClear();
    expect(undoLatest()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({ id: 'a', bubble_up_at: null });
  });

  it('runOpenBubble does not call the confirm callback, and shows no notification, when the popover is cancelled', async () => {
    const { w } = mountActions(mkCard());
    const onConfirmed = vi.fn();
    (w.vm as unknown as { runOpenBubble: (cb: () => void) => boolean }).runOpenBubble(onConfirmed);

    await w.findComponent({ name: 'BubbleMenuButton' }).vm.$emit('cancelled');

    expect(onConfirmed).not.toHaveBeenCalled();
    expect(useNotificationList().value).toHaveLength(0);
  });

  it('a plain (non-keyboard) confirm on BubbleMenuButton shows no notification', async () => {
    const { w } = mountActions(mkCard());
    await w.findComponent({ name: 'BubbleMenuButton' }).vm.$emit('confirmed', '2026-05-01T08:00:00Z');
    expect(useNotificationList().value).toHaveLength(0);
  });
});

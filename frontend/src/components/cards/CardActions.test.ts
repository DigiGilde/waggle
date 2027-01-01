import { nextTick, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import type { Card } from '../../types/api';
import { _resetStatusNotificationForTests, undoLatest } from '../../lib/statusNotification';
import { _resetNotificationsForTests, useNotificationList } from '../notifications';

const patchMutate = vi.fn();
const patchPending = ref(false);

vi.mock('../../api/hooks', () => ({
  usePatchCard: () => ({ mutate: patchMutate, isPending: patchPending }),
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

type ToggleElement = HTMLElement & { selected?: boolean };

function toggle(w: ReturnType<typeof mount>, text: string) {
  const el = w.find(`nldd-toggle-button[text="${text}"]`);
  if (!el.exists()) throw new Error(`toggle "${text}" not found`);
  return el;
}

// A click on nldd-toggle-button flips its own `selected`, then fires `change`.
// The test-setup stub does neither, so this does both, on the element itself.
async function press(w: ReturnType<typeof mount>, text: string): Promise<ToggleElement> {
  const el = toggle(w, text).element as ToggleElement;
  el.selected = el.getAttribute('selected') !== 'true';
  el.dispatchEvent(new CustomEvent('change', { detail: { selected: el.selected, value: 'on' } }));
  await nextTick();
  return el;
}

// The stub has no `selected` property, so Vue writes the attribute - until
// press() has set one, and from then on Vue sets the property.
const isSelected = (el: ToggleElement) =>
  ('selected' in el ? el.selected === true : el.getAttribute('selected') === 'true');

function selectedStages(w: ReturnType<typeof mount>) {
  return w.findAll('nldd-toggle-button')
    .filter((t) => isSelected(t.element as ToggleElement))
    .map((t) => t.attributes('text'));
}

beforeEach(() => {
  patchMutate.mockClear();
  patchPending.value = false;
});

describe('CardActions onCompleted', () => {
  it('calls onCompleted when an inbox card is marked Voltooid', async () => {
    const { w, onCompleted } = mountActions(mkCard());
    await press(w, 'Voltooid');
    expect(patchMutate).toHaveBeenCalled();
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });

  it('calls onCompleted when a reading-list card is marked Gelezen', async () => {
    const { w, onCompleted } = mountActions(mkCard({ track: 'reading_list' }));
    await press(w, 'Gelezen');
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });

  it('does not call onCompleted for non-completing stages (Doe nu)', async () => {
    const { w, onCompleted } = mountActions(mkCard());
    await press(w, 'Doe nu');
    expect(patchMutate).toHaveBeenCalled();
    expect(onCompleted).not.toHaveBeenCalled();
  });
});

describe('CardActions status row', () => {
  const done = '2026-06-29T10:00:00Z';

  it.each([
    [mkCard({ started_at: done }), 'Doe nu'],
    [mkCard({ viewed_at: null }), 'Nieuw'],
    [mkCard(), 'Backlog'],
    [mkCard({ completed_at: done }), 'Voltooid'],
    [mkCard({ track: 'reading_list' }), 'Ongelezen'],
    [mkCard({ track: 'reading_list', completed_at: done }), 'Gelezen'],
  ])('selects only the current stage "%s"', (card, label) => {
    const { w } = mountActions(card);
    expect(selectedStages(w)).toEqual([label]);
  });

  it('selects no stage while the card is bubbled: the Bubble up button carries that', () => {
    const bubbled = new Date(Date.now() + 86_400_000).toISOString();
    expect(selectedStages(mountActions(mkCard({ bubble_up_at: bubbled })).w)).toEqual([]);
    expect(selectedStages(mountActions(mkCard({ track: 'reading_list', bubble_up_at: bubbled })).w)).toEqual([]);
  });

  it.each([
    [mkCard(), ['Doe nu', 'Nieuw', 'Backlog', 'bubble', 'Voltooid']],
    [mkCard({ track: 'reading_list' }), ['Ongelezen', 'bubble', 'Gelezen']],
  ])('keeps the stages in section order, Bubble up included', (card, order) => {
    const { w } = mountActions(card);
    const group = w.find('nldd-toggle-button-group');
    expect([...group.element.children].map((el) => el.getAttribute('text') ?? 'bubble')).toEqual(order);
    const bubble = w.findComponent({ name: 'BubbleMenuButton' });
    expect(bubble.attributes()).toMatchObject({ variant: 'full', shortcut: 'B' });
  });

  it('names the group after its "Status" heading', () => {
    const { w } = mountActions(mkCard());
    const group = w.find('nldd-toggle-button-group');
    expect(group.attributes()).toMatchObject({ type: 'button', appearance: 'neutral-base' });
    const heading = w.find(`[id="${group.attributes('accessible-labeled-by')}"]`);
    expect(heading.text()).toBe('Status');
  });

  it('puts each stage key on its toggle', () => {
    const shortcuts = (w: ReturnType<typeof mount>) => Object.fromEntries(
      w.findAll('nldd-toggle-button').map((t) => [t.attributes('text'), t.attributes('shortcut')]),
    );
    expect(shortcuts(mountActions(mkCard()).w)).toEqual({
      'Doe nu': 'D', Nieuw: undefined, Backlog: 'L', Voltooid: 'V',
    });
    expect(shortcuts(mountActions(mkCard({ track: 'reading_list' })).w)).toEqual({ Ongelezen: 'D', Gelezen: 'V' });
  });

  it.each([
    ['Doe nu', mkCard(), { started_at: expect.any(String), completed_at: null, bubble_up_at: null }],
    ['Nieuw', mkCard(), { started_at: null, completed_at: null, bubble_up_at: null, viewed_at: null }],
    ['Backlog', mkCard({ started_at: done }), { started_at: null, completed_at: null, bubble_up_at: null }],
    ['Backlog', mkCard({ viewed_at: null }), { started_at: null, completed_at: null, bubble_up_at: null, viewed_at: expect.any(String) }],
    ['Ongelezen', mkCard({ track: 'reading_list', completed_at: done }), { completed_at: null }],
  ])('pressing "%s" sends that stage', async (label, card, fields) => {
    const { w } = mountActions(card);
    await press(w, label);
    expect(patchMutate).toHaveBeenCalledTimes(1);
    expect(patchMutate).toHaveBeenCalledWith({ id: 'c1', ...fields });
  });

  it('undoes the toggle\'s own flip, and moves the selection once the card changes', async () => {
    const { w } = mountActions(mkCard({ started_at: done }));
    const backlog = await press(w, 'Backlog');
    expect(patchMutate).toHaveBeenCalledTimes(1);
    expect(backlog.selected).toBe(false);

    await w.setProps({ card: mkCard() });
    expect(selectedStages(w)).toEqual(['Backlog']);
  });

  it('does nothing when the current stage is pressed, and keeps it selected', async () => {
    const { w, onCompleted } = mountActions(mkCard({ completed_at: done }));
    const voltooid = await press(w, 'Voltooid');
    expect(patchMutate).not.toHaveBeenCalled();
    expect(onCompleted).not.toHaveBeenCalled();
    expect(voltooid.selected).toBe(true);
    await press(w, 'Backlog');
    expect(patchMutate).toHaveBeenCalledTimes(1);
  });

  // NLDD reads `disabled` with hasAttribute(), so an idle group drops it.
  it('disables the stages only while a patch is pending', async () => {
    const { w } = mountActions(mkCard());
    const group = w.find('nldd-toggle-button-group');
    expect(group.attributes('disabled')).toBeUndefined();
    patchPending.value = true;
    await nextTick();
    expect(group.attributes('disabled')).toBe('true');
    patchPending.value = false;
    await nextTick();
    expect(group.attributes('disabled')).toBeUndefined();
  });
});

describe('CardActions notes toggle', () => {
  // The label already says what a click does; aria-pressed would contradict it.
  it.each([
    [false, 'Toon mijn notities', undefined],
    [true, 'Verberg mijn notities', 'true'],
  ])('with showNotes=%s reads "%s", expanded=%s, never pressed', (showNotes, label, expanded) => {
    const w = mount(CardActions, {
      props: { card: mkCard(), showNotes, onToggleNotes: vi.fn() },
      global: { config: { compilerOptions: { isCustomElement: (t: string) => t.startsWith('nldd-') } } },
    });
    const btn = w.findAll('nldd-button').find((b) => b.attributes('text') === label);
    expect(btn).toBeDefined();
    // `expandable` would draw a chevron that points down in both states.
    expect(btn!.attributes('expandable')).toBeUndefined();
    expect(btn!.attributes('expanded')).toBe(expanded);
    expect(btn!.attributes('aria-pressed')).toBeUndefined();
  });
});

describe('CardActions track switch', () => {
  it.each([
    ['todo', 'Verplaats naar leeslijst', { track: 'reading_list' }],
    ['reading_list', 'Verplaats naar Nog te doen', { track: 'todo' }],
  ] as const)('from %s offers "%s"', async (track, label, patch) => {
    const { w } = mountActions(mkCard({ track }));
    const btn = w.get(`nldd-button[text="${label}"]`);
    expect(btn.attributes('accessible-label')).toBe(`${label} W`);
    await btn.trigger('click');
    expect(patchMutate.mock.calls[0][0]).toMatchObject(patch);
  });
});

describe('CardActions channel-context toggle', () => {
  // The toggle lives in CardDetailsModal now, directly above "Antwoord in
  // thread" - this guards against it drifting back into the action row.
  it('is never rendered here', () => {
    const { w } = mountActions(mkCard());
    expect(w.findAll('nldd-button').map((b) => b.attributes('text'))).not.toContain(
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
      viewed_at: '2026-04-27T00:00:00Z',
    });
  });

  it('runBacklog takes an opened card out of Nieuw, and its undo puts it back', () => {
    const { w } = mountActions(mkCard({ viewed_at: null }));
    expect((w.vm as unknown as { runBacklog: () => boolean }).runBacklog()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith(expect.objectContaining({ viewed_at: expect.any(String) }));

    patchMutate.mockClear();
    expect(undoLatest()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1', viewed_at: null }));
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
      viewed_at: '2026-04-27T00:00:00Z',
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
    expect(patchMutate).toHaveBeenCalledWith({
      id: 'a', bubble_up_at: null, viewed_at: '2026-06-29T10:00:00Z',
    });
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

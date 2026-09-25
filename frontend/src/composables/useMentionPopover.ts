import { onScopeDispose, ref, type Ref } from 'vue';

import type { MentionMap, ResolvedMention } from '../lib/mentions';
import { refElement } from '../lib/refElement';

export interface MentionPopoverState {
  user: ResolvedMention;
  anchor: HTMLElement;
}

/**
 * Click-to-open profile card for resolved @-mentions. The markup is v-html,
 * so we delegate: `bind` is a function template-ref on the message
 * container; the listener maps `.mm-mention[data-mm-user]` back to the user.
 * Re-clicking the same mention toggles it closed.
 */
export function useMentionPopover(getMap: () => MentionMap): {
  popover: Ref<MentionPopoverState | null>;
  // Vue function-ref: receives Element | ComponentPublicInstance | null.
  bind: (el: unknown) => void;
  close: () => void;
} {
  const popover = ref<MentionPopoverState | null>(null);
  let bound: HTMLElement | null = null;

  function close() {
    popover.value = null;
  }

  function onClick(e: MouseEvent) {
    const target = e.target as HTMLElement | null;
    const el = target?.closest?.('.mm-mention') as HTMLElement | null;
    if (!el) return;
    const key = el.dataset.mmUser;
    if (!key) return;
    // Don't also open the card the mention sits in.
    e.preventDefault();
    e.stopPropagation();
    const map = getMap();
    // hasOwn: don't resolve `__proto__`/`constructor` via the prototype chain.
    const user = Object.prototype.hasOwnProperty.call(map, key)
      ? map[key]
      : undefined;
    if (!user) return;
    if (popover.value?.anchor === el) {
      close();
      return;
    }
    popover.value = { user, anchor: el };
  }

  // The button's native click already opens the popover; stop the Enter/
  // Space keydown from also bubbling to the card (CardRow @keydown opens
  // the modal). Do NOT preventDefault - native activation must still fire.
  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    const el = (e.target as HTMLElement | null)?.closest?.(
      '.mm-mention',
    ) as HTMLElement | null;
    if (!el || !el.dataset.mmUser) return;
    e.stopPropagation();
  }

  function bind(el: unknown) {
    const next = refElement(el);
    if (next === bound) return;
    if (bound) {
      bound.removeEventListener('click', onClick);
      bound.removeEventListener('keydown', onKeydown);
    }
    bound = next;
    if (bound) {
      bound.addEventListener('click', onClick);
      bound.addEventListener('keydown', onKeydown);
    }
  }

  onScopeDispose(() => {
    if (bound) {
      bound.removeEventListener('click', onClick);
      bound.removeEventListener('keydown', onKeydown);
    }
  });

  return { popover, bind, close };
}

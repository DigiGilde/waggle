import type { PanelId } from '../stores/hiddenPanels';
import { hiddenBefore } from './panes';

/** The minimum widths in .panes of CategoryPanes.vue, and the line beside each panel. */
const CATEGORIES_PX = 248 + 1;
const MESSAGES_PX = 320 + 1;
const LIST_PX = 721;
const MESSAGE_PX = 480;

/** In the order they stand in. */
const PANES = ['categories', 'messages', 'main'] as const;
export type CardPane = (typeof PANES)[number];

const PANELS: PanelId[] = ['menu', 'categories', 'messages'];

interface Situation {
  /** What the panes have together. */
  width: number;
  /** Whether anything fits beside a page at all. */
  sideBySide: boolean;
  /** Whether the messages of a category stand beside the one that is open. */
  hasMessages: boolean;
  /** The panels the reader hid. */
  isHidden: (panel: PanelId) => boolean;
}

export interface CardPanes {
  shown: CardPane[];
  /** The hidden panels each pane has the button of: those right before it. */
  buttons: Record<CardPane, PanelId[]>;
  /** Whether the categories have room, hidden or not. */
  fitsCategories: boolean;
}

/**
 * Which panes show on a page with cards, and where hidden panels can be brought
 * back. Where three do not fit the categories go: the list of the message has
 * them.
 */
export function cardPanes({ width, sideBySide, hasMessages, isHidden }: Situation): CardPanes {
  const fits = {
    menu: sideBySide,
    categories: sideBySide && width >= CATEGORIES_PX + (hasMessages ? MESSAGES_PX + MESSAGE_PX : LIST_PX),
    messages: sideBySide && hasMessages && width >= MESSAGES_PX + MESSAGE_PX,
  };
  const hidden = (['menu', 'categories', 'messages'] as const).filter((panel) => fits[panel] && isHidden(panel));
  const shown = PANES.filter((pane) => pane === 'main' || (fits[pane] && !hidden.includes(pane)));
  return {
    shown,
    buttons: hiddenBefore(PANES, { shown, panels: PANELS, hidden }),
    fitsCategories: fits.categories,
  };
}

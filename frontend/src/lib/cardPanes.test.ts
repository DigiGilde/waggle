import { describe, expect, it } from 'vitest';

import type { PanelId } from '../stores/hiddenPanels';
import { cardPanes } from './cardPanes';

const LIST = 249 + 721;
const MESSAGE = 249 + 321 + 480;

type Situation = Parameters<typeof cardPanes>[0];

function panes(situation: Partial<Situation> & { hidden?: PanelId[] } = {}) {
  const { hidden = [], ...rest } = situation;
  return cardPanes({
    width: MESSAGE,
    sideBySide: true,
    hasMessages: true,
    isHidden: (panel) => hidden.includes(panel),
    ...rest,
  });
}

const NO_BUTTONS = { categories: [], messages: [], main: [] };

describe('cardPanes', () => {
  it('has the categories beside a list, and the messages too beside one of them', () => {
    expect(panes({ hasMessages: false }).shown).toEqual(['categories', 'main']);
    expect(panes().shown).toEqual(['categories', 'messages', 'main']);
  });

  it('leaves out what does not fit, the categories first', () => {
    expect(panes({ hasMessages: false, width: LIST }).shown).toEqual(['categories', 'main']);
    expect(panes({ hasMessages: false, width: LIST - 1 }).shown).toEqual(['main']);
    expect(panes({ width: MESSAGE - 1 }).shown).toEqual(['messages', 'main']);
    expect(panes({ width: 321 + 480 }).shown).toEqual(['messages', 'main']);
    expect(panes({ width: 321 + 480 - 1 }).shown).toEqual(['main']);
  });

  it('shows only the page where nothing goes beside it, whatever is hidden', () => {
    const hidden: PanelId[] = ['menu', 'categories', 'messages'];
    expect(panes({ sideBySide: false, hidden }))
      .toEqual({ shown: ['main'], buttons: NO_BUTTONS, fitsCategories: false });
  });

  it('hides each panel by itself, with its button on what stands after it', () => {
    expect(panes({ hidden: ['menu'] }).buttons).toEqual({ ...NO_BUTTONS, categories: ['menu'] });
    expect(panes({ hidden: ['categories'] })).toEqual({
      shown: ['messages', 'main'], buttons: { ...NO_BUTTONS, messages: ['categories'] }, fitsCategories: true,
    });
    expect(panes({ hidden: ['messages'] })).toMatchObject({
      shown: ['categories', 'main'], buttons: { ...NO_BUTTONS, main: ['messages'] },
    });
    expect(panes({ hidden: ['menu', 'categories', 'messages'] })).toMatchObject({
      shown: ['main'], buttons: { ...NO_BUTTONS, main: ['menu', 'categories', 'messages'] },
    });
  });

  it('has no button for a panel that would not fit', () => {
    expect(panes({ width: MESSAGE - 1, hidden: ['categories'] }).buttons).toEqual(NO_BUTTONS);
    expect(panes({ hasMessages: false, hidden: ['messages'] }).buttons).toEqual(NO_BUTTONS);
  });
});

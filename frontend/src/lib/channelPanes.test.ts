import { describe, expect, it } from 'vitest';

import type { PanelId } from '../stores/hiddenPanels';
import { channelPanes } from './channelPanes';

const ALL = 248 + 280 + 440;

type Situation = Parameters<typeof channelPanes>[0];

function panes(situation: Partial<Situation> & { hidden?: PanelId[] } = {}) {
  const { hidden = [], ...rest } = situation;
  return channelPanes({
    width: ALL,
    sideBySide: true,
    picked: 'channel',
    hasTeam: true,
    isHidden: (panel) => hidden.includes(panel),
    ...rest,
  });
}

const NO_BUTTONS = { teams: [], channels: [], main: [] };

describe('channelPanes', () => {
  it('adds a panel with every step', () => {
    expect(panes({ picked: 'nothing', hasTeam: false }).shown).toEqual(['teams', 'main']);
    expect(panes({ picked: 'team' }).shown).toEqual(['teams', 'channels', 'main']);
    expect(panes().shown).toEqual(['teams', 'channels', 'main']);
  });

  it.each([['nothing', 'teams'], ['team', 'channels'], ['channel', 'main']] as const)(
    'shows one at a time without room for more, whatever is hidden (%s)',
    (picked, pane) => {
      const hidden: PanelId[] = ['menu', 'teams', 'channels'];
      expect(panes({ sideBySide: false, picked, hidden })).toEqual({ shown: [pane], buttons: NO_BUTTONS });
    },
  );

  it('leaves out the teams where three do not fit', () => {
    expect(panes({ width: ALL - 1 })).toEqual({ shown: ['channels', 'main'], buttons: NO_BUTTONS });
    expect(panes({ width: ALL - 1, picked: 'team' }).shown).toEqual(['channels', 'main']);
  });

  it('has the teams beside a channel that is in none', () => {
    expect(panes({ hasTeam: false }).shown).toEqual(['teams', 'main']);
    expect(panes({ hasTeam: false, width: ALL - 1 }).shown).toEqual(['teams', 'main']);
  });

  it('hides each panel by itself, with its button on what stands after it', () => {
    expect(panes({ hidden: ['menu'] })).toEqual({
      shown: ['teams', 'channels', 'main'], buttons: { ...NO_BUTTONS, teams: ['menu'] },
    });
    expect(panes({ hidden: ['teams'] })).toEqual({
      shown: ['channels', 'main'], buttons: { ...NO_BUTTONS, channels: ['teams'] },
    });
    expect(panes({ hidden: ['channels'] })).toEqual({
      shown: ['teams', 'main'], buttons: { ...NO_BUTTONS, main: ['channels'] },
    });
    expect(panes({ hidden: ['menu', 'channels'] }).buttons).toEqual({
      teams: ['menu'], channels: [], main: ['channels'],
    });
    expect(panes({ hidden: ['menu', 'teams', 'channels'] })).toEqual({
      shown: ['main'], buttons: { ...NO_BUTTONS, main: ['menu', 'teams', 'channels'] },
    });
  });

  it('shows a hidden panel while there is something to pick in it', () => {
    const hidden: PanelId[] = ['teams', 'channels'];
    expect(panes({ picked: 'nothing', hasTeam: false, hidden })).toEqual({
      shown: ['teams', 'main'], buttons: NO_BUTTONS,
    });
    expect(panes({ picked: 'team', hidden })).toEqual({
      shown: ['channels', 'main'], buttons: { ...NO_BUTTONS, channels: ['teams'] },
    });
  });

  it('has no button for teams it has no room for', () => {
    expect(panes({ width: ALL - 1, hidden: ['teams', 'channels'] })).toEqual({
      shown: ['main'], buttons: { ...NO_BUTTONS, main: ['channels'] },
    });
  });

  it('brings back the teams beside a channel that is in none, room or not', () => {
    expect(panes({ width: ALL - 1, hasTeam: false, hidden: ['teams', 'channels'] })).toEqual({
      shown: ['main'], buttons: { ...NO_BUTTONS, main: ['teams'] },
    });
  });
});

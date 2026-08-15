import { describe, expect, it } from 'vitest';

import type { ChannelCandidate } from '../../../types/api';
import { channelInsertText, channelLabel } from './channelPick';

function candidate(overrides: Partial<ChannelCandidate> = {}): ChannelCandidate {
  return {
    id: 'ch1',
    display_name: 'Random',
    type: 'O',
    same_team: true,
    team_display_name: '',
    reference: '~random',
    ...overrides,
  };
}

describe('channelInsertText', () => {
  it('inserts the literal ~slug for a channel in the team being posted in', () => {
    expect(channelInsertText(candidate())).toBe('~random ');
  });

  it('inserts the full URL for a channel in another team', () => {
    const other = candidate({
      same_team: false,
      team_display_name: 'Team Twee',
      reference: 'https://mm.example.com/team-twee/channels/random',
    });

    expect(channelInsertText(other)).toBe('https://mm.example.com/team-twee/channels/random ');
  });

  it('keeps the trailing space either way', () => {
    expect(channelInsertText(candidate())).toMatch(/ $/);
    expect(
      channelInsertText(candidate({ same_team: false, reference: 'https://example.com/x' })),
    ).toMatch(/ $/);
  });
});

describe('channelLabel', () => {
  it('names the channel for a same-team row', () => {
    expect(channelLabel(candidate())).toBe('Random');
  });

  it('names the team and the link for an other-team row', () => {
    const label = channelLabel(candidate({ same_team: false, team_display_name: 'Team Twee' }));

    expect(label).toBe('Random in Team Twee, voegt een link in');
  });
});

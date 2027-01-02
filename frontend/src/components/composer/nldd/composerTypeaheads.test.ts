import type { Typeahead, TypeaheadCandidate } from '@nldd/design-system/rich-text-editor';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { recentChannels, recentMentions } from '../../../lib/recentPicks';
import type { ChannelCandidate, MentionCandidate } from '../../../types/api';
import {
  EMOJI_QUERY,
  MENTION_QUERY,
  composerTypeaheads,
  emojiStarterSet,
  recordTypeaheadChoice,
} from './composerTypeaheads';
import { loadDutchEmoji } from '../../../lib/dutchEmoji';
import { loadRecents } from './emojiRecents';

/** The element anchors a list's query the same way: whole text after the trigger. */
const accepts = (query: string, text: string) => new RegExp(`^(?:${query})$`, 'u').test(text);

function person(overrides: Partial<MentionCandidate> = {}): MentionCandidate {
  return { id: 'u-sam', username: 'sam', display_name: 'Sam Vega', avatar_version: 0, ...overrides };
}

function channel(overrides: Partial<ChannelCandidate> = {}): ChannelCandidate {
  return {
    id: 'ch1',
    display_name: 'Algemeen',
    type: 'O',
    same_team: true,
    team_display_name: '',
    reference: '~algemeen',
    ...overrides,
  };
}

function list(lists: Typeahead[], trigger: string): Typeahead {
  const found = lists.find((t) => t.trigger === trigger);
  if (!found) throw new Error(`no ${trigger} list`);
  return found;
}

async function rows(t: Typeahead, query: string): Promise<TypeaheadCandidate[]> {
  return t.source(query);
}

function insert(t: Typeahead, c: TypeaheadCandidate): string {
  return t.insert?.(c) ?? '';
}

beforeEach(() => localStorage.clear());

describe('queries', () => {
  it('lets a mention carry accents, a + and one space', () => {
    expect(accepts(MENTION_QUERY, 'josé')).toBe(true);
    expect(accepts(MENTION_QUERY, 'Ærø')).toBe(true);
    expect(accepts(MENTION_QUERY, 'plus+one')).toBe(true);
    expect(accepts(MENTION_QUERY, 'anne schuth')).toBe(true);
    expect(accepts(MENTION_QUERY, 'anne de vries')).toBe(false);
    expect(accepts(MENTION_QUERY, 'anne ')).toBe(false);
  });

  it('keeps a shortcode lower case, so :D and :P stay kaomoji', () => {
    expect(accepts(EMOJI_QUERY, '+1')).toBe(true);
    expect(accepts(EMOJI_QUERY, 'smile_cat')).toBe(true);
    expect(accepts(EMOJI_QUERY, 'cafeïne')).toBe(true);
    expect(accepts(EMOJI_QUERY, 'D')).toBe(false);
    expect(accepts(EMOJI_QUERY, 'P')).toBe(false);
  });
});

describe('which lists', () => {
  it('offers only emoji without a mention or channel source', () => {
    const lists = composerTypeaheads({ mentions: null, channels: null, mentionUnavailableHint: null });
    expect(lists.map((t) => t.trigger)).toEqual([':']);
  });

  it('adds @ and ~ when their sources are there', () => {
    const lists = composerTypeaheads({
      mentions: { fetch: async () => [], accountId: null },
      channels: { fetch: async () => [] },
      mentionUnavailableHint: null,
    });
    expect(lists.map((t) => t.trigger)).toEqual([':', '@', '~']);
  });
});

describe('emoji', () => {
  const emoji = () =>
    list(composerTypeaheads({ mentions: null, channels: null, mentionUnavailableHint: null }), ':');

  it('shows the full shortcode and inserts the emoji itself with a space', async () => {
    const [first] = await rows(emoji(), '+1');
    expect(first.text).toBe('+1:');
    expect(first.symbol).toBe('👍');
    expect(insert(emoji(), first)).toBe('👍 ');
  });

  it('finds an emoji by its Dutch name, shows that name and inserts the emoji', async () => {
    await loadDutchEmoji();
    const [first] = await rows(emoji(), 'bedankt');
    expect(first).toMatchObject({ text: 'pray:', supportingText: 'bedankt', symbol: '🙏' });
    expect(insert(emoji(), first)).toBe('🙏 ');
    recordTypeaheadChoice(first);
    expect(loadRecents()[0]).toBe('pray');
  });

  it('closes without a word when nothing matches', () => {
    expect(emoji().emptyText?.('qqqqq')).toBeNull();
  });

  it('remembers a pick and puts it first on a bare colon', async () => {
    const t = emoji();
    const [rocket] = await rows(t, 'rocket');
    recordTypeaheadChoice(rocket);
    expect(loadRecents()[0]).toBe('rocket');

    const starter = await rows(t, '');
    expect(starter[0].id).toBe('rocket');
    expect(starter).toHaveLength(25);
  });

  it('lists a recent once in the starter set', () => {
    localStorage.setItem('waggle:emoji-recents', JSON.stringify(['smile']));
    const ids = emojiStarterSet().map((c) => c.id);
    expect(ids.filter((s) => s === 'smile')).toHaveLength(1);
  });
});

describe('@-mention', () => {
  const mentionList = (
    fetch: (q: string) => Promise<MentionCandidate[]>,
    accountId: string | null = 'acc1',
    hint: string | null = null,
  ) =>
    list(
      composerTypeaheads({ mentions: { fetch, accountId }, channels: null, mentionUnavailableHint: hint }),
      '@',
    );

  it('leads with the username it inserts, the display name under it', async () => {
    const t = mentionList(async () => [person()]);
    const [row] = await rows(t, 'sa');
    expect(row.text).toBe('sam');
    expect(row.supportingText).toBe('Sam Vega');
    // NLDD's default insert then writes `@sam `.
    expect(t.insert).toBeUndefined();
  });

  it('leaves the second line out when there is no display name', async () => {
    const [row] = await rows(mentionList(async () => [person({ display_name: '' })]), 'sa');
    expect(row.text).toBe('sam');
    expect(row.supportingText).toBeUndefined();
  });

  it('asks the source with the query as typed, accents and spaces included', async () => {
    const asked: string[] = [];
    const t = mentionList(async (q) => {
      asked.push(q);
      return [];
    });
    await rows(t, 'josé');
    await rows(t, 'anne schuth');
    expect(asked).toEqual(['josé', 'anne schuth']);
  });

  it('loads the avatar through the proxy only with an account', async () => {
    const [withAccount] = await rows(mentionList(async () => [person({ avatar_version: 7 })]), 'sa');
    expect(withAccount.avatar?.src).toBe('/api/mm/avatar/u-sam?v=7&account_id=acc1');

    const [without] = await rows(mentionList(async () => [person()], null), 'sa');
    expect(without.avatar?.src).toBeUndefined();
  });

  it('names the avatar after the person, so its initials are not the username', async () => {
    const [named] = await rows(mentionList(async () => [person()]), 'sa');
    expect(named.avatar?.name).toBe('Sam Vega');

    const [unnamed] = await rows(mentionList(async () => [person({ display_name: '' })], null), 'sa');
    expect(unnamed.avatar).toBeDefined();
    expect(unnamed.avatar?.name).toBeUndefined();
  });

  it('hoists recent people on a bare @, not on a query', async () => {
    recentMentions.record('noor');
    const t = mentionList(async () => [person(), person({ id: 'u-noor', username: 'noor' })]);
    expect((await rows(t, '')).map((r) => r.text)).toEqual(['noor', 'sam']);
    expect((await rows(t, 'n')).map((r) => r.text)).toEqual(['sam', 'noor']);
  });

  it('records the username once a row is chosen', async () => {
    const [row] = await rows(mentionList(async () => [person()]), 'sa');
    expect(recentMentions.read()).toEqual([]);
    recordTypeaheadChoice(row);
    expect(recentMentions.read()).toEqual(['sam']);
  });

  it('explains an empty list', () => {
    const t = mentionList(async () => []);
    expect(t.emptyText?.('')).toBe('Begin met typen om iemand te vinden in dit kanaal');
    expect(t.emptyText?.('zzz')).toBe('Geen personen in dit kanaal gevonden');
  });

  it('closes without a word once the sentence goes on after the name', async () => {
    expect(mentionList(async () => []).emptyText?.('sam komt')).toBeNull();
    expect(mentionList(async () => [], 'acc1', 'Kies eerst een kanaal bij Aan').emptyText?.('sam komt')).toBeNull();

    const failing = mentionList(async () => {
      throw new Error('502');
    });
    await rows(failing, 'sam komt');
    expect(failing.emptyText?.('sam komt')).toBeNull();
  });

  it('puts the hint first, typed query or not', () => {
    const hint = 'Kies eerst een kanaal bij Aan';
    const t = mentionList(async () => [], 'acc1', hint);
    expect(t.emptyText?.('')).toBe(hint);
    expect(t.emptyText?.('no')).toBe(hint);
  });

  it('says so when the people could not be loaded, and recovers', async () => {
    let fail = true;
    const t = mentionList(async () => {
      if (fail) throw new Error('502');
      return [];
    });
    expect(await rows(t, 'sa')).toEqual([]);
    expect(t.emptyText?.('sa')).toBe('Personen konden niet worden geladen');

    fail = false;
    await rows(t, 'sa');
    expect(t.emptyText?.('sa')).toBe('Geen personen in dit kanaal gevonden');
  });
});

describe('~channel', () => {
  const channelList = (fetch: (q: string) => Promise<ChannelCandidate[]>) =>
    list(composerTypeaheads({ mentions: null, channels: { fetch }, mentionUnavailableHint: null }), '~');

  it('inserts the literal ~slug for a channel in the team being posted in', async () => {
    const t = channelList(async () => [channel()]);
    const [row] = await rows(t, 'alg');
    expect(row.text).toBe('Algemeen');
    expect(row.supportingText).toBe('~algemeen');
    expect(row.icon).toBe('globe');
    expect(insert(t, row)).toBe('~algemeen ');
  });

  it('inserts the URL for a channel in another team, and says so in the row', async () => {
    const other = channel({
      id: 'ch2',
      display_name: 'Directie',
      type: 'P',
      same_team: false,
      team_display_name: 'Ander Team',
      reference: 'https://mm.example.com/team2/channels/directie',
    });
    const t = channelList(async () => [other]);
    const [row] = await rows(t, 'dir');
    expect(row.supportingText).toBe('Ander Team, voegt een link in');
    expect(row.icon).toBe('lock-closed');
    expect(insert(t, row)).toBe('https://mm.example.com/team2/channels/directie ');
  });

  it('hoists recent channels on a bare ~ and records by id', async () => {
    const t = channelList(async () => [channel(), channel({ id: 'ch2', reference: '~random' })]);
    const initial = await rows(t, '');
    recordTypeaheadChoice(initial[1]);
    expect(recentChannels.read()).toEqual(['ch2']);
    expect((await rows(t, '')).map((r) => r.id)).toEqual(['ch2', 'ch1']);
  });

  it('explains an empty list, without the @ hint', () => {
    const lists = composerTypeaheads({
      mentions: null,
      channels: { fetch: async () => [] },
      mentionUnavailableHint: 'Kies eerst een kanaal bij Aan',
    });
    const t = list(lists, '~');
    expect(t.emptyText?.('')).toBe('Begin met typen om een kanaal te vinden');
    expect(t.emptyText?.('x')).toBe('Geen kanalen gevonden');
  });

  it('says so when the channels could not be loaded', async () => {
    const t = channelList(async () => {
      throw new Error('502');
    });
    expect(await rows(t, 'x')).toEqual([]);
    expect(t.emptyText?.('x')).toBe('Kanalen konden niet worden geladen');
  });
});

describe('custom emoji', () => {
  const emojiWith = (names: () => readonly string[]) =>
    list(
      composerTypeaheads({
        mentions: null,
        channels: null,
        mentionUnavailableHint: null,
        customEmoji: names,
      }),
      ':',
    );

  it('answers synchronously, a custom row as text that inserts :name: with a space', () => {
    const t = emojiWith(() => ['partyparrot']);
    const found = t.source('partyp');
    expect(found).toBeInstanceOf(Array);
    const [row] = found as TypeaheadCandidate[];
    expect(row).toMatchObject({ id: 'custom:partyparrot', text: 'partyparrot:', supportingText: 'Zelfgemaakte emoji' });
    expect(row.symbol).toBeUndefined();
    expect(insert(t, row)).toBe(':partyparrot: ');
  });

  it('ranks a custom prefix hit among the unicode ones, before the substring hits', async () => {
    const ids = (await rows(emojiWith(() => ['partyparrot', 'shipit', 'waggle']), 'par')).map((r) => r.id);
    const at = ids.indexOf('custom:partyparrot');
    expect(ids.slice(at - 1, at + 2)).toEqual(['partying_face', 'custom:partyparrot', 'department_store']);
  });

  it('reads the list on every key, so one that loads later is used', async () => {
    let names: readonly string[] = [];
    const t = emojiWith(() => names);
    expect((await rows(t, 'shipi')).map((r) => r.id)).toEqual([]);

    names = ['shipit'];
    expect((await rows(t, 'shipi')).map((r) => r.id)).toEqual(['custom:shipit']);
  });

  it('does not read the list on a bare colon', async () => {
    const names = vi.fn(() => ['partyparrot']);
    await rows(emojiWith(names), '');
    expect(names).not.toHaveBeenCalled();
  });

  it('remembers a custom pick and offers it on a bare colon, only with a server', async () => {
    const t = emojiWith(() => ['partyparrot']);
    const [row] = await rows(t, 'partyparrot');
    recordTypeaheadChoice(row);
    expect(loadRecents()[0]).toBe('partyparrot');

    expect((await rows(t, ''))[0].id).toBe('custom:partyparrot');
    expect(emojiStarterSet().map((c) => c.id)).not.toContain('custom:partyparrot');
    expect(emojiStarterSet()).toHaveLength(25);
  });
});

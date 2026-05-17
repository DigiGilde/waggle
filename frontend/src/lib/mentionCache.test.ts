import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  _resetMentionCache,
  clearMentionCache,
  readResolvedMentions,
  writeResolvedMentions,
} from './mentionCache';
import type { ResolvedMentionUser } from '../types/api';

function u(username: string): ResolvedMentionUser {
  return {
    user_id: `id-${username}`,
    username,
    display_name: `Name ${username}`,
    avatar_version: 1,
    position: 'Eng',
  };
}

beforeEach(() => _resetMentionCache());
afterEach(() => vi.useRealTimers());

describe('mentionCache', () => {
  it('returns a cached user as a hit and leaves unknowns missing', () => {
    writeResolvedMentions('chan-1', { alice: u('alice') });
    const { hit, missing } = readResolvedMentions('chan-1', ['alice', 'bob']);
    expect(hit.alice.display_name).toBe('Name alice');
    expect(missing).toEqual(['bob']);
  });

  it('is channel-scoped: a hit in one channel is a miss in another', () => {
    writeResolvedMentions('chan-1', { alice: u('alice') });
    const r = readResolvedMentions('chan-2', ['alice']);
    expect(r.hit).toEqual({});
    expect(r.missing).toEqual(['alice']);
  });

  it('bypasses the cache without a channelId (all missing, write no-op)', () => {
    writeResolvedMentions('', { alice: u('alice') });
    writeResolvedMentions(null, { bob: u('bob') });
    const r = readResolvedMentions(null, ['alice', 'bob']);
    expect(r.hit).toEqual({});
    expect(r.missing).toEqual(['alice', 'bob']);
  });

  it('matches usernames case-insensitively', () => {
    writeResolvedMentions('chan-1', { alice: u('alice') });
    const { hit, missing } = readResolvedMentions('chan-1', ['ALICE']);
    expect(hit.alice.user_id).toBe('id-alice');
    expect(missing).toEqual([]);
  });

  it('expires entries after the TTL', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-18T00:00:00Z'));
    writeResolvedMentions('chan-1', { alice: u('alice') });
    expect(readResolvedMentions('chan-1', ['alice']).missing).toEqual([]);

    vi.setSystemTime(new Date('2026-05-19T01:00:00Z')); // +25h > 24h TTL
    const r = readResolvedMentions('chan-1', ['alice']);
    expect(r.hit).toEqual({});
    expect(r.missing).toEqual(['alice']);
  });

  it('only caches positives (empty write is a no-op)', () => {
    writeResolvedMentions('chan-1', {});
    expect(readResolvedMentions('chan-1', ['alice']).missing).toEqual(['alice']);
  });

  it('writes through to localStorage (separator-agnostic)', () => {
    writeResolvedMentions('chan-1', { alice: u('alice') });
    const raw = localStorage.getItem('waggle:mentioncache:v1');
    expect(raw).toBeTruthy();
    expect(raw).toContain('id-alice'); // payload, not the internal key
  });

  it('survives a reload: persisted blob is re-read after the mirror clears', () => {
    writeResolvedMentions('chan-1', { alice: u('alice') });
    const raw = localStorage.getItem('waggle:mentioncache:v1');
    _resetMentionCache(); // wipes the in-memory mirror (and storage)
    localStorage.setItem('waggle:mentioncache:v1', raw as string); // simulate reload
    // mem is null now, so this read must come back from localStorage with
    // whatever key format the implementation used.
    const { hit, missing } = readResolvedMentions('chan-1', ['alice']);
    expect(hit.alice.user_id).toBe('id-alice');
    expect(missing).toEqual([]);
  });

  it('clearMentionCache wipes the cache and any namespaced variants', () => {
    writeResolvedMentions('chan-1', { alice: u('alice') });
    // a hypothetical per-user namespaced key must also be removed
    localStorage.setItem('waggle:mentioncache:v1:user-x', '{"x":1}');
    clearMentionCache();
    expect(readResolvedMentions('chan-1', ['alice']).missing).toEqual(['alice']);
    expect(localStorage.getItem('waggle:mentioncache:v1')).toBeNull();
    expect(localStorage.getItem('waggle:mentioncache:v1:user-x')).toBeNull();
  });

  it('actively prunes expired entries on load (no write needed)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-18T00:00:00Z'));
    writeResolvedMentions('chan-1', { alice: u('alice') });
    const raw = localStorage.getItem('waggle:mentioncache:v1') as string;

    vi.setSystemTime(new Date('2026-05-20T00:00:00Z')); // +48h, expired
    _resetMentionCache(); // drop the in-memory mirror...
    localStorage.setItem('waggle:mentioncache:v1', raw); // ...restore stale blob

    // First read triggers load(), which must prune + persist the removal.
    expect(readResolvedMentions('chan-1', ['alice']).missing).toEqual(['alice']);
    expect(localStorage.getItem('waggle:mentioncache:v1')).not.toContain(
      'id-alice',
    );
  });
});

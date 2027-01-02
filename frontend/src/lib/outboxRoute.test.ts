import { QueryClient } from '@tanstack/vue-query';
import { describe, expect, it } from 'vitest';

import { outgoingQk } from '../api/outgoingPosts';
import type { ScheduledPost } from '../types/api';
import { outboxLanding, outboxPostRoute, outboxRoute } from './outboxRoute';

const landing = (states?: ScheduledPost['state'][]) => {
  const client = new QueryClient();
  if (states) client.setQueryData(outgoingQk.topLevel('all'), { items: states.map((state) => ({ state })) });
  return outboxLanding(client);
};

describe('the address of Uitgaande post', () => {
  it('leads to what did not go out', () => {
    expect(landing(['scheduled', 'failed'])).toEqual(outboxRoute('mislukt'));
  });

  it.each([
    ['all went well', ['scheduled'] as ScheduledPost['state'][]],
    ['there is nothing', []],
    ['nothing is fetched yet', undefined],
  ])('leads to what is waiting when %s', (_, states) => {
    expect(landing(states)).toEqual(outboxRoute('wacht'));
  });

  it.each([
    ['scheduled', undefined, 'wacht'],
    ['sending', undefined, 'wacht'],
    ['failed', undefined, 'mislukt'],
    ['cancelled', 'thread_changed', 'mislukt'],
    ['cancelled', 'cancelled_by_user', 'verzonden'],
    ['sent', undefined, 'verzonden'],
  ] as const)('opens a post that is %s (%s) in %s', (state, cancellation_reason, category) => {
    expect(outboxPostRoute({ id: 'p1', state, cancellation_reason } as ScheduledPost))
      .toEqual({ ...outboxRoute(category) as object, query: { bericht: 'p1' } });
  });
});

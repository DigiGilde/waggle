/** Moves the read cursors of one channel and of the threads in it. */
import { useMarkChannelRead, useMarkChannelReadAll, useMarkThreadRead } from '../api/unread';
import { notificationBus } from '../components/notifications';

/** One cursor write. Written as a list so a partial failure can be reported
 *  per ledger instead of as one verdict. */
export interface CursorWrite {
  /** What the notification names when this one fails. */
  ledger: 'channel' | 'thread';
  run: () => Promise<unknown>;
}

export function threadWord(count: number): string {
  return `${count} ${count === 1 ? 'draadje' : 'draadjes'}`;
}

export function useCursorWrites(where: () => { accountId: string; channelId: string }) {
  const markChannelRead = useMarkChannelRead();
  const markChannelReadAll = useMarkChannelReadAll();
  const markThreadRead = useMarkThreadRead();

  function channelBoundedWrite(postId: string): CursorWrite {
    return { ledger: 'channel', run: () => markChannelRead.mutateAsync({ ...where(), postId }) };
  }

  function channelUnboundedWrite(): CursorWrite {
    return { ledger: 'channel', run: () => markChannelReadAll.mutateAsync(where()) };
  }

  function threadWrite(threadId: string, timestamp: number): CursorWrite {
    return {
      ledger: 'thread',
      run: () => markThreadRead.mutateAsync({ ...where(), threadId, timestamp }),
    };
  }

  /** Several writes, one click. Success needs no notification: the page itself shows
   *  what moved. A failure is said, per ledger. There is deliberately no undo. */
  async function runWrites(writes: CursorWrite[]): Promise<void> {
    const results = await Promise.allSettled(writes.map((w) => w.run()));
    let failChannel = false;
    let failThreads = 0;
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') return;
      if (writes[i]!.ledger === 'channel') failChannel = true;
      else failThreads += 1;
    });
    if (!failChannel && !failThreads) return;

    const parts: string[] = [];
    if (failChannel) parts.push('het kanaal');
    if (failThreads > 0) parts.push(threadWord(failThreads));
    notificationBus.add({ message: `Bijwerken van ${parts.join(' en ')} is mislukt.` });
  }

  return { channelBoundedWrite, channelUnboundedWrite, threadWrite, runWrites };
}

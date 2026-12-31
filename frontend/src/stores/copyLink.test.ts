import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { _resetNotificationsForTests, useNotificationList } from '../components/notifications';
import { copyMmLink, useUncopiedLink } from './copyLink';

const writeText = vi.fn();
const { link, dismiss } = useUncopiedLink();

function setClipboard(value: unknown): void {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
}

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined);
  setClipboard({ writeText });
});

afterEach(() => {
  dismiss();
  _resetNotificationsForTests();
});

describe('copyMmLink', () => {
  it('copies the link and says so', async () => {
    await copyMmLink('https://mm.example.com/team/pl/p1');

    expect(writeText).toHaveBeenCalledExactlyOnceWith('https://mm.example.com/team/pl/p1');
    expect(useNotificationList().value.map((n) => n.message)).toEqual(['Link gekopieerd']);
    expect(link.value).toBeNull();
  });

  it('copies a web link when Waggle opens the desktop app', async () => {
    await copyMmLink('mattermost://mm.example.com/chat/team/messages/@sam');

    expect(writeText).toHaveBeenCalledWith('https://mm.example.com/chat/team/messages/@sam');
  });

  it.each([
    ['refuses', () => writeText.mockRejectedValue(new DOMException('denied', 'NotAllowedError'))],
    ['has no clipboard', () => setClipboard(undefined)],
  ])('keeps the link on hand when the browser %s', async (_name, arrange) => {
    arrange();
    await copyMmLink('https://mm.example.com/team/pl/p1');

    expect(link.value).toBe('https://mm.example.com/team/pl/p1');
    expect(useNotificationList().value).toHaveLength(0);
  });

  it('does nothing without a link', async () => {
    await copyMmLink(null);

    expect(writeText).not.toHaveBeenCalled();
    expect(link.value).toBeNull();
  });
});

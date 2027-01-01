import { describe, expect, it } from 'vitest';

import { messageRoute, openMessageId, pageOf } from './messageRoute';

describe('messageRoute', () => {
  it('is a page below that of the list, within its category if it has those', () => {
    expect(messageRoute('notes', 'c1')).toEqual({ name: 'notes-message', params: { cardId: 'c1' } });
    expect(messageRoute('nog-te-doen', 'c1', 'backlog'))
      .toEqual({ name: 'nog-te-doen-message', params: { category: 'backlog', cardId: 'c1' } });
  });

  it('says which message is open', () => {
    expect(openMessageId({ params: { category: 'backlog', cardId: 'c1' } })).toBe('c1');
    expect(openMessageId({ params: { category: 'backlog' } })).toBeUndefined();
  });

  it('has the reader on the page of the list with either open', () => {
    expect(pageOf({ name: 'notes', meta: {} })).toBe('notes');
    expect(pageOf({ name: 'notes-message', meta: { parent: 'notes' } })).toBe('notes');
  });
});

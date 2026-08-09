import { describe, expect, it } from 'vitest';

import { ApiError } from '../api/client';
import { accountErrorTarget } from './accountErrors';

function validationError(field: string): ApiError {
  return new ApiError(
    422,
    { detail: [{ type: 'value_error', loc: ['body', field], msg: 'nope' }] },
    'HTTP 422',
  );
}

describe('accountErrorTarget', () => {
  it('sends an invalid token to the token field', () => {
    const target = accountErrorTarget(new ApiError(422, { detail: 'Mattermost token invalid' }, ''));
    expect(target.field).toBe('token');
    expect(target.message).toContain('Token is ongeldig');
  });

  it('sends a rejected base_url to the base-URL field, not the token field', () => {
    expect(accountErrorTarget(validationError('base_url')).field).toBe('baseUrl');
  });

  it('keeps a rejected token shape on the token field', () => {
    expect(accountErrorTarget(validationError('token')).field).toBe('token');
  });

  it('sends an unreachable server to the base-URL field', () => {
    const target = accountErrorTarget(new ApiError(502, { detail: 'failed: OSError' }, ''));
    expect(target.field).toBe('baseUrl');
    expect(target.message).toContain('niet bereiken');
  });

  it('sends a duplicate server to the base-URL field', () => {
    expect(accountErrorTarget(new ApiError(409, {}, '')).field).toBe('baseUrl');
  });

  it('keeps "nothing to update" panel-level', () => {
    expect(accountErrorTarget(new ApiError(400, {}, '')).field).toBeNull();
  });

  // The reason this returns a target rather than null: an error with no status
  // used to render nothing at all.
  it.each([
    ['a network failure', new TypeError('Failed to fetch')],
    ['an abort', new DOMException('aborted', 'AbortError')],
    ['a bare string', 'boom'],
    ['null', null],
  ])('shows %s panel-level instead of silently', (_name, err) => {
    const target = accountErrorTarget(err);
    expect(target.field).toBeNull();
    expect(target.message).toBe('Opslaan mislukt.');
  });

  it('never returns an empty message', () => {
    const cases = [400, 409, 422, 502, 418, undefined];
    for (const status of cases) {
      const err = status === undefined ? new Error('x') : new ApiError(status, {}, '');
      expect(accountErrorTarget(err).message.length).toBeGreaterThan(0);
    }
  });
});

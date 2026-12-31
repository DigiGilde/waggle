import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RouteLocationNormalized } from 'vue-router';

import { api, ApiError } from '../api/client';
import { makeAuthGuard, rememberReturnTo, RETURN_TO_KEY } from './authGuard';

function route(fullPath: string, name: string, requiresAuth = true): RouteLocationNormalized {
  const path = fullPath.split(/[?#]/)[0];
  return { fullPath, path, name, meta: { requiresAuth } } as unknown as RouteLocationNormalized;
}

const CONCEPT = '/concept-berichten?bericht=0b9f3c52-7a1e-4d68-9c35-2f1d8e6a4b70';

let me: { authenticated: boolean; terms_accepted?: boolean };
const onServerError = vi.fn();
const guard = makeAuthGuard(onServerError);

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  me = { authenticated: false };
  vi.spyOn(api, 'get').mockImplementation(async () => me);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('authGuard', () => {
  it('lets a public route through without asking', async () => {
    expect(await guard(route('/inloggen', 'login', false))).toBe(true);
    expect(api.get).not.toHaveBeenCalled();
  });

  it('sends a logged-out visit to the login page', async () => {
    expect(await guard(route('/leeslijst', 'reading-list'))).toEqual({ name: 'login' });
    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBeNull();
  });

  it('remembers a logged-out visit to a concept link', async () => {
    expect(await guard(route(CONCEPT, 'drafts'))).toEqual({ name: 'login' });
    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBe(CONCEPT);
  });

  it('remembers it when the API answers 401', async () => {
    vi.mocked(api.get).mockRejectedValue(new ApiError(401, null, 'HTTP 401'));
    expect(await guard(route(CONCEPT, 'drafts'))).toEqual({ name: 'login' });
    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBe(CONCEPT);
  });

  it('returns to the concept once after login', async () => {
    await guard(route(CONCEPT, 'drafts'));
    me = { authenticated: true, terms_accepted: true };

    expect(await guard(route('/', 'postvak'))).toBe(CONCEPT);
    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBeNull();
    expect(await guard(route('/', 'postvak'))).toBe(true);
  });

  it('keeps it through the terms page', async () => {
    await guard(route(CONCEPT, 'drafts'));
    me = { authenticated: true, terms_accepted: false };

    expect(await guard(route('/', 'postvak'))).toEqual({ name: 'welkom' });
    expect(await guard(route('/welkom', 'welkom'))).toBe(true);
    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBe(CONCEPT);

    me = { authenticated: true, terms_accepted: true };
    expect(await guard(route('/', 'postvak'))).toBe(CONCEPT);
  });

  it('remembers the concept when terms still have to be accepted', async () => {
    me = { authenticated: true, terms_accepted: false };
    expect(await guard(route(CONCEPT, 'drafts'))).toEqual({ name: 'welkom' });
    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBe(CONCEPT);
  });

  it('does not redirect to the page the user is already going to', async () => {
    sessionStorage.setItem(RETURN_TO_KEY, CONCEPT);
    me = { authenticated: true, terms_accepted: true };

    expect(await guard(route(CONCEPT, 'drafts'))).toBe(true);
    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBeNull();
  });

  it.each([
    ['//evil.example'],
    [`//evil.example${CONCEPT}`],
    [`https://evil.example${CONCEPT}`],
    ['/elders'],
    ['/concept-berichten'],
    [`${CONCEPT}&next=//evil.example`],
    ['javascript:alert(1)'],
  ])('ignores and clears a stored %j', async (stored) => {
    sessionStorage.setItem(RETURN_TO_KEY, stored);
    me = { authenticated: true, terms_accepted: true };

    expect(await guard(route('/', 'postvak'))).toBe(true);
    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBeNull();
  });

  it('sends a user who accepted the terms away from /welkom', async () => {
    me = { authenticated: true, terms_accepted: true };
    expect(await guard(route('/welkom', 'welkom'))).toEqual({ name: 'postvak' });
  });

  it('lets the user through when the API fails, and reports it', async () => {
    vi.mocked(api.get).mockRejectedValue(new ApiError(502, null, 'HTTP 502'));
    expect(await guard(route('/', 'postvak'))).toBe(true);
    expect(onServerError).toHaveBeenCalledTimes(1);
  });

  it('lets the user through when the API is unreachable', async () => {
    vi.mocked(api.get).mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await guard(route('/', 'postvak'))).toBe(true);
    expect(onServerError).not.toHaveBeenCalled();
  });
});

describe('rememberReturnTo', () => {
  it('remembers a concept link without its fragment', () => {
    rememberReturnTo(`${CONCEPT}#iets`);
    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBe(CONCEPT);
  });

  it.each([['/concept-berichten'], ['/instellingen'], ['/concept-berichten?bericht=x']])(
    'remembers nothing for %j',
    (path) => {
      rememberReturnTo(path);
      expect(sessionStorage.getItem(RETURN_TO_KEY)).toBeNull();
    },
  );
});

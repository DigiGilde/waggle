import { afterEach, expect, it } from 'vitest';

import { deepActiveElement } from './deepActiveElement';

afterEach(() => {
  document.body.innerHTML = '';
});

it('looks through nested shadow roots', () => {
  const outer = document.createElement('div');
  document.body.append(outer);
  const inner = document.createElement('div');
  outer.attachShadow({ mode: 'open' }).append(inner);
  const input = document.createElement('input');
  inner.attachShadow({ mode: 'open' }).append(input);
  input.focus();
  expect(deepActiveElement()).toBe(input);
});

it('returns an ordinary focused element as it is', () => {
  const input = document.createElement('input');
  document.body.append(input);
  input.focus();
  expect(deepActiveElement()).toBe(input);
});

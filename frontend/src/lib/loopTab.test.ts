import { afterEach, describe, expect, it, vi } from 'vitest';

import { deepActiveElement } from './deepActiveElement';
import { loopTab, tabStops } from './loopTab';

afterEach(() => {
  document.body.innerHTML = '';
});

function container(html: string): HTMLElement {
  const el = document.createElement('div');
  el.tabIndex = -1;
  el.innerHTML = html;
  document.body.append(el);
  return el;
}

function shadowButton(host: Element): HTMLElement {
  const button = document.createElement('button');
  host.attachShadow({ mode: 'open' }).append(button);
  return button;
}

describe('tabStops', () => {
  it('lists what Tab reaches, in tree order', () => {
    const root = container(
      '<button id="a"></button><span><input id="b"></span><button tabindex="-1"></button>'
      + '<button disabled></button><div contenteditable="false"></div><a id="c" href="#"></a><div id="d" tabindex="0"></div>',
    );
    expect(tabStops(root).map((el) => el.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('looks into shadow roots and skips what is not shown', () => {
    const root = container('<div id="host"></div><button id="closed"></button>');
    const inner = shadowButton(root.querySelector('#host')!);
    vi.spyOn(root.querySelector<HTMLElement>('#closed')!, 'checkVisibility').mockReturnValue(false);
    expect(tabStops(root)).toEqual([inner]);
  });
});

describe('loopTab', () => {
  function press(root: HTMLElement, shiftKey = false) {
    const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, cancelable: true });
    loopTab(root, e);
    return e.defaultPrevented;
  }

  it('goes round at both ends, through a shadow root, and leaves the rest to the browser', () => {
    const root = container('<button id="first"></button><button id="mid"></button><div id="host"></div>');
    const first = root.querySelector<HTMLElement>('#first')!;
    const last = shadowButton(root.querySelector('#host')!);

    last.focus();
    expect(press(root)).toBe(true);
    expect(deepActiveElement()).toBe(first);
    expect(press(root, true)).toBe(true);
    expect(deepActiveElement()).toBe(last);

    root.querySelector<HTMLElement>('#mid')!.focus();
    expect(press(root)).toBe(false);
    expect(press(root, true)).toBe(false);

    root.focus();
    expect(press(root)).toBe(false);
    expect(press(root, true)).toBe(true);
    expect(deepActiveElement()).toBe(last);
  });

  it('ignores other keys and a container without stops', () => {
    const root = container('<button></button>');
    root.querySelector('button')!.focus();
    const e = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
    loopTab(root, e);
    expect(e.defaultPrevented).toBe(false);
    expect(press(container('<p></p>'))).toBe(false);
  });
});

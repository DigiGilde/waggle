import { afterEach, describe, expect, it } from 'vitest';

import { isEditableTarget } from './editableTarget';

/** A minimal stand-in for an NLDD field: an open shadow root wrapping an <input>.
 *  Real Lit elements don't boot in happy-dom, so we register our own. */
class StubField extends HTMLElement {
  input: HTMLInputElement;
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    this.input = document.createElement('input');
    root.appendChild(this.input);
  }
}
if (!customElements.get('stub-field')) customElements.define('stub-field', StubField);

const mounted: HTMLElement[] = [];
function mount<T extends HTMLElement>(el: T): T {
  document.body.appendChild(el);
  mounted.push(el);
  return el;
}

/** keydown dispatched at `el`, with composed so it crosses shadow boundaries. */
function keydownAt(el: EventTarget): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key: '/', bubbles: true, composed: true });
  el.dispatchEvent(e);
  return e;
}

describe('isEditableTarget', () => {
  afterEach(() => {
    mounted.splice(0).forEach((el) => el.remove());
  });

  it('is true for native text-editing controls', () => {
    for (const tag of ['input', 'textarea', 'select'] as const) {
      const el = mount(document.createElement(tag));
      let seen: Event | undefined;
      el.addEventListener('keydown', (e) => (seen = e));
      keydownAt(el);
      expect(isEditableTarget(seen!)).toBe(true);
    }
  });

  it('is true for a contenteditable element', () => {
    const el = mount(document.createElement('div'));
    el.setAttribute('contenteditable', 'true');
    let seen: Event | undefined;
    el.addEventListener('keydown', (e) => (seen = e));
    keydownAt(el);
    expect(isEditableTarget(seen!)).toBe(true);
  });

  it('is false for a non-editable element', () => {
    const el = mount(document.createElement('div'));
    let seen: Event | undefined;
    el.addEventListener('keydown', (e) => (seen = e));
    keydownAt(el);
    expect(isEditableTarget(seen!)).toBe(false);
  });

  it('is false for a web-component host with no editable inside', () => {
    const el = mount(document.createElement('div'));
    // A plain custom-element-like host: contentEditable false, not an input tag.
    let seen: Event | undefined;
    el.addEventListener('keydown', (e) => (seen = e));
    keydownAt(el);
    expect(isEditableTarget(seen!)).toBe(false);
  });

  it('reads composedPath()[0]: an input inside a web component is editable', () => {
    // happy-dom does NOT retarget e.target to the host (a real browser does), so
    // this asserts the helper reads composedPath()[0] and does not crash on a
    // shadow-dispatched event. The real retargeting regression - '/' opening
    // search while typing in an <nldd-text-field> - is pinned by a Playwright e2e
    // (tests/e2e/shortcut-guard-shadow.spec.ts), which is the only place e.target
    // is actually the host.
    const field = mount(new StubField());
    let seen: Event | undefined;
    field.addEventListener('keydown', (e) => (seen = e));
    keydownAt(field.input);
    expect(seen).toBeDefined();
    expect(seen!.composedPath()[0]).toBe(field.input);
    expect(isEditableTarget(seen!)).toBe(true);
  });
});

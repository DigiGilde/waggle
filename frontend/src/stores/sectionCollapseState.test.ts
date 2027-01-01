import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';

import {
  useSectionCollapseState,
  resetSectionCollapseState,
} from './sectionCollapseState';

describe('useSectionCollapseState', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSectionCollapseState();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('seeds defaults on first registration', () => {
    const { open } = useSectionCollapseState({ 'doe-nu': true, voltooid: false });
    expect(open['doe-nu']).toBe(true);
    expect(open.voltooid).toBe(false);
  });

  it('toggle wisselt open/dicht', () => {
    const { open, toggle } = useSectionCollapseState({ backlog: false });
    toggle('backlog');
    expect(open.backlog).toBe(true);
    toggle('backlog');
    expect(open.backlog).toBe(false);
  });

  it('set forceert open=true voor zoek-auto-expand', () => {
    const { open, set } = useSectionCollapseState({ voltooid: false });
    set('voltooid', true);
    expect(open.voltooid).toBe(true);
    set('voltooid', true);
    expect(open.voltooid).toBe(true);
  });

  it('persist schrijft naar localStorage onder unified key', async () => {
    const { toggle } = useSectionCollapseState({ backlog: false });
    toggle('backlog');
    await new Promise((r) => setTimeout(r, 0));

    const raw = localStorage.getItem('waggle:section-collapse-v1');
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!);
    expect(parsed.backlog).toBe(true);
  });

  it('reload herleeft stored state, defaults overschrijven niet', () => {
    localStorage.setItem(
      'waggle:section-collapse-v1',
      JSON.stringify({ backlog: true, voltooid: true }),
    );
    const { open } = useSectionCollapseState({ backlog: false, voltooid: false });
    expect(open.backlog).toBe(true);
    expect(open.voltooid).toBe(true);
  });

  it('keeps writing after the first page that used it is gone', async () => {
    const page = (use: (state: ReturnType<typeof useSectionCollapseState>) => void) =>
      mount(defineComponent({
        setup() {
          use(useSectionCollapseState({}));
          return () => h('div');
        },
      }));
    page(() => {}).unmount();

    page((state) => state.set('kanalen:a1:t1', true));
    await nextTick();
    expect(JSON.parse(localStorage.getItem('waggle:section-collapse-v1')!))
      .toEqual({ 'kanalen:a1:t1': true });
  });

  it('multiple consumers share the same store', () => {
    const a = useSectionCollapseState({ 'doe-nu': true });
    const b = useSectionCollapseState({ 'leeslijst-ongelezen': true });
    a.toggle('doe-nu');
    expect(b.open['doe-nu']).toBe(false);
    expect(b.open['leeslijst-ongelezen']).toBe(true);
  });
});

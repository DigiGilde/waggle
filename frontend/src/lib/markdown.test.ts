import { describe, expect, it } from 'vitest';

import { renderSafeMarkdown } from './markdown';

describe('renderSafeMarkdown', () => {
  it('strips class attributes from inline HTML', () => {
    const out = renderSafeMarkdown('<span class="evil">hello</span>');
    expect(out).not.toMatch(/class=/);
    expect(out).toMatch(/hello/);
  });

  it('keeps href / target / rel on links', () => {
    const out = renderSafeMarkdown('[example](https://example.com)');
    expect(out).toMatch(/href="https:\/\/example.com"/);
    expect(out).toMatch(/target="_blank"/);
    expect(out).toMatch(/rel="noopener noreferrer"/);
  });

  it('keeps GFM task-list checkboxes (type / checked / disabled)', () => {
    const out = renderSafeMarkdown('- [x] done\n- [ ] todo');
    expect(out).toMatch(/type="checkbox"/);
    expect(out).toMatch(/checked/);
    expect(out).toMatch(/disabled/);
    expect(out).not.toMatch(/class=/);
  });

  it('substitutes emoji shortcodes', () => {
    const out = renderSafeMarkdown(':see_no_evil:');
    expect(out).toContain('🙈');
  });
});

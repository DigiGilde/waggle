import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The fence lines borrow NLDD's own code-block classes rather than a copy of
 * its private tokens, so the surface follows any restyle. The price is a name
 * dependency, and NLDD retires names inside 0.8.x patch releases - a class that
 * stops existing takes the background with it and puts the ``` back on a bare
 * row, which is the defect this was built to fix.
 */
const styles = readFileSync(
  path.join(
    process.cwd(),
    'node_modules/@nldd/design-system/dist/components/inputs/text-editor/text-editor.styles.js',
  ),
  'utf8',
);

describe('the NLDD code-block classes hideMarkers leans on', () => {
  it.each(['cm-md-codeblock', 'cm-md-codeblock-first', 'cm-md-codeblock-last'])(
    'still carries a rule for .%s',
    (cls) => {
      expect(styles).toContain(`.${cls} {`);
    },
  );

  it('still paints the background on the base class', () => {
    // Without this the fence rows are transparent and only the content tints.
    const rule = /\.cm-md-codeblock \{([^}]*)\}/.exec(styles)?.[1] ?? '';
    expect(rule).toContain('background-color');
  });
});

/**
 * E2E for the composer: the formatting toolbar, link handling, and that a typed
 * markdown link is sent as clean markdown rather than escaped `\[text\](url)`.
 */
import { expect, test } from './fixtures/stack';
import type { EditorState } from '@codemirror/state';
import type { Page } from '@playwright/test';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { ensureCardContentStub } from './fixtures/cardContent';
import { findCardIdBySourceId, login } from './fixtures/login';
import { scrollPageTo, scrollTop } from './fixtures/page';
import { letTypeaheadTakeKeys } from './fixtures/typeahead';

/**
 * Import a one-card bundle and open its card, so a test has a live reply
 * composer. The e2e backend has no Mattermost account, so a card can only get
 * here through the import wizard.
 *
 * The 30s waits are for a contended runner: e2e has taken 608s where it usually
 * takes 130s.
 */
async function seedCardAndOpenComposer(page: Page, tag: string, message = 'Een bericht om op te reageren.') {
  const sourceId = `e2e-src-${tag}-` + process.pid;
  const now = new Date().toISOString();
  const bundle = {
    format_version: 1,
    exported_at: now,
    encrypted: false,
    data: {
      cards: [
        {
          id: crypto.randomUUID(),
          source: 'mattermost',
          source_id: sourceId,
          track: 'reading_list',
          started_at: null,
          completed_at: null,
          position: 100,
          bubble_up_at: null,
          viewed_at: null,
          source_data: {
            post_id: `e2e-post-${tag}-` + process.pid,
            channel_id: 'ch1',
            channel_name: 'town-square',
            permalink: 'https://example.com/team1/pl/post-link',
            thread_root_id: null,
          },
          notes: '',
          created_at: now,
          updated_at: now,
        },
      ],
      settings: {
        sync_interval_seconds: 300,
        theme: 'system',
        open_links_in_desktop_app: false,
      },
    },
  };

  const stub = await ensureCardContentStub(page);
  stub.set(sourceId, {
    message,
    author_display_name: 'Sam Bakker',
    channel_display_name: 'town-square',
    team_name: 'team1',
  });

  const tmpFile = path.join(os.tmpdir(), `waggle-e2e-${tag}-${process.pid}.json`);
  await fs.writeFile(tmpFile, JSON.stringify(bundle));
  try {
    await page.goto('/instellingen');
    await page.getByRole('heading', { name: 'Mijn data' }).scrollIntoViewIfNeeded();
    await page.getByLabel('Exportbestand', { exact: true }).setInputFiles(tmpFile);
    await page.getByRole('radio', { name: /samenvoegen/i }).check();
    await page.getByRole('button', { name: /start import/i }).first().click();
    await expect(
      page.getByRole('status').filter({ hasText: /voorvertoning geladen/i }),
    ).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: /importeer/i }).click();
    await expect(
      page.getByRole('status').filter({ hasText: /import voltooid/i }),
    ).toBeVisible({ timeout: 30_000 });
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }

  const dbCardId = await findCardIdBySourceId(page.context().request, sourceId);
  await page.goto('/leeslijst');
  const card = page.locator(`nldd-card[data-card-id="${dbCardId}"]`);
  await expect(card).toBeVisible();
  await card.click();

  const dialog = page.locator('nldd-window');
  await expect(dialog).toBeVisible();
  return dialog;
}

test('typed markdown link is sent as clean markdown; toolbar + Cmd/Ctrl+K work', async ({
  page,
}) => {
  await login(page);

  // Capture the outgoing reply body; return a minimal success response.
  let sentMessage: string | null = null;
  await page.route('**/api/cards/*/reply', async (route) => {
    const body = route.request().postDataJSON() as { message: string };
    sentMessage = body.message;
    await route.fulfill({ json: { ok: true } });
  });

  const dialog = await seedCardAndOpenComposer(page, 'link');

  {
    // A source editor: the assertions read the element's `value`, not rendered
    // HTML. Notes are collapsed on a card without them, so this is the only
    // editor in the dialog.
    const editorHost = dialog.locator('waggle-text-editor');
    const replyEditor = editorHost.locator('.cm-content');
    const source = () => editorHost.evaluate((el: Element) => (el as { value?: string }).value ?? '');
    await replyEditor.click();

    // 1. Footer toolbar is present.
    await expect(dialog.locator('[role="toolbar"][aria-label="Opmaak"]')).toBeVisible();
    await expect(dialog.locator('[data-testid="fmt-bold"]')).toBeVisible();

    // 2. Heading dropdown (Paragraaf/Kop 1-6) applies a heading to the line.
    await page.keyboard.type('Een kop');
    await dialog.locator('[data-testid="fmt-heading"]').click();
    await page.getByText('Kop 2', { exact: true }).click();
    await expect.poll(source).toBe('## Een kop');
    // Move the caret off the line: the marker is only shown on the construct
    // being edited, so this is where `## ` disappears and the line reads as a
    // heading rather than as source.
    await page.keyboard.press('Enter');
    await expect(replyEditor.locator('.cm-line').first()).toHaveText('Een kop');

    // Clear it again so the line below starts fresh.
    await replyEditor.click();
    await page.keyboard.press('ControlOrMeta+KeyA');
    await page.keyboard.press('Backspace');
    await expect.poll(source).toBe('');

    // (Link-bar scheme-normalisation google.com->https and email->mailto, plus
    // word-at-cursor wrapping, are covered by LinkBar.test.ts /
    // composerCommands.test.ts; they're flaky to drive through real-browser
    // focus here.)

    // 3. Typed markdown link syntax stays exactly that in the source.
    await page.keyboard.type('[Klik hier](https://example.com)');
    await expect.poll(source).toBe('[Klik hier](https://example.com)');

    // 4. With the caret in the link the editor offers an open badge, which opens
    //    it in a new tab.
    const badge = editorHost.locator('a.cm-link-badge[href="https://example.com"]');
    await expect(badge).toBeVisible();
    const popupPromise = page.context().waitForEvent('page');
    await badge.click();
    const popup = await popupPromise;
    expect(popup.url()).toContain('example.com');
    await popup.close();

    // 5. Ctrl/Cmd+K opens the inline link-bar, prefilled from the link the caret
    //    is in.
    await replyEditor.click();
    await page.keyboard.press('ControlOrMeta+KeyK');
    const urlField = dialog.getByLabel('URL');
    await expect(urlField).toBeVisible();
    await expect(urlField).toHaveValue('https://example.com');
    await page.keyboard.press('Escape');
    await expect(urlField).toBeHidden();

    // 6. Send -> the outgoing message is clean markdown, not escaped.
    await dialog.getByRole('button', { name: 'Verzend' }).click();
    await expect.poll(() => sentMessage, { timeout: 15_000 }).not.toBeNull();
    expect(sentMessage).toBe('[Klik hier](https://example.com)');
    expect(sentMessage).not.toContain('\\[');
  }
});

/**
 * The composer box is one input: its padding belongs to the editor. NLDD ships
 * `focusFromPoint` for this; a plain `focus()` restores the caret where it was,
 * so clicking below the last line would silently drop you back up the document.
 */
test('a click on the composer padding puts the caret where you clicked', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'caret');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');

  await editor.locator('.cm-content').click();
  await page.keyboard.type('regel een');
  await page.keyboard.press('Enter');
  await page.keyboard.type('regel twee');
  // Caret back to the very start, so a restore-the-old-caret focus is visible.
  await page.keyboard.press('ControlOrMeta+Home');

  const box = dialog.locator('.field-box').first();
  const lastLine = editor.locator('.cm-line').last();
  const target = await lastLine.boundingBox();
  const boxBox = await box.boundingBox();
  if (!target || !boxBox) throw new Error('no layout');
  // Inside the box, past the end of the text, level with the last line.
  await page.mouse.click(boxBox.x + boxBox.width - 4, target.y + target.height / 2);

  const textBefore = await editor.evaluate((el: Element) => {
    const ed = el as unknown as { value: string; getSelection: () => { start: number } };
    return ed.value.slice(0, ed.getSelection().start);
  });
  expect(textBefore).toBe('regel een\nregel twee');
});

/**
 * `<u>` and `<mark>` exist for notes only: Mattermost renders neither, so a
 * message carrying one would look different once sent. The toolbar hides the
 * buttons, but the commands live on the element and a keymap or a stray menu
 * value could still reach them - so the editor refuses them too.
 */
test('a Mattermost composer refuses the notes-only marks, notes accept them', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'marks');

  const reply = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');
  await reply.locator('.cm-content').click();
  await page.keyboard.type('belangrijk');
  await reply.evaluate((el: Element) => {
    (el as unknown as { toggleUnderline: () => void }).toggleUnderline();
  });
  await expect
    .poll(() => reply.evaluate((el: Element) => (el as { value?: string }).value ?? ''))
    .toBe('belangrijk');
  // No button for it either.
  await expect(dialog.locator('[data-testid="fmt-underline"]')).toHaveCount(0);

  await dialog.getByRole('button', { name: /toon mijn notities/i }).click();
  const notes = dialog.locator('waggle-text-editor[accessible-label="Notities"]');
  await notes.locator('.cm-content').click();
  await page.keyboard.type('belangrijk');
  // With a collapsed caret a mark toggle inserts an empty pair, the way bold
  // does; select the word so the assertion is about wrapping, not insertion.
  await page.keyboard.press('ControlOrMeta+KeyA');
  await notes.evaluate((el: Element) => {
    (el as unknown as { toggleUnderline: () => void }).toggleUnderline();
  });
  await expect
    .poll(() => notes.evaluate((el: Element) => (el as { value?: string }).value ?? ''))
    .toBe('<u>belangrijk</u>');
  await expect(dialog.locator('[data-testid="fmt-underline"]')).toHaveCount(1);

  // The tags show while you are in the pair, and hide once focus leaves the text.
  const line = notes.locator('.cm-line').first();
  await expect(line).toHaveText('<u>belangrijk</u>');
  await reply.locator('.cm-content').focus();
  await expect(line).toHaveText('belangrijk');
  await notes.locator('.cm-content').focus();
  await expect(line).toHaveText('<u>belangrijk</u>');
});

/** Mattermost does not render `==`, so the editor must not show it as a highlight. */
test('== stays plain text in the composer', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'equals');
  const reply = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');
  await reply.locator('.cm-content').click();
  await page.keyboard.type('dit ==blijft== staan');
  await page.keyboard.press('Enter');
  await expect(reply.locator('.cm-line').first()).toHaveText('dit ==blijft== staan');
});

/**
 * The typing surface is capped so the toolbar stays next to the text, and the
 * cap follows the room available rather than a fixed height. Measured under the
 * old fixed 24rem: the toolbar 168px below the fold in the new-message window at
 * 560px tall, and here a 451px composer inside the 388px this dialog can show.
 * The 480px viewport is deliberate - at 560 the card modal still just fits.
 */
test('a long draft never pushes the toolbar out of the dialog', async ({ page }) => {
  await login(page);
  await page.setViewportSize({ width: 1200, height: 480 });
  const dialog = await seedCardAndOpenComposer(page, 'height');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');

  await editor.evaluate((el: Element) => {
    (el as { value?: string }).value = Array.from(
      { length: 40 }, (_, i) => `regel ${i + 1}`,
    ).join('\n');
  });

  const fits = await editor.evaluate((el: Element) => {
    const box = el.closest('.field-box') as HTMLElement;
    const scroll = el.parentElement!.parentElement as HTMLElement;
    // Modal.vue makes the dialog body the single scroll region.
    let body: HTMLElement | null = box.parentElement;
    while (body && getComputedStyle(body).overflowY !== 'auto') body = body.parentElement;
    if (!body) throw new Error('no scroll region found');
    return {
      composer: Math.round(box.getBoundingClientRect().height),
      visible: body.clientHeight,
      capBinds: scroll.scrollHeight > scroll.clientHeight + 1,
    };
  });

  // Text and toolbar visible at once: the composer fits the room it has.
  expect(fits.composer,
    `composer ${fits.composer}px does not fit the ${fits.visible}px the dialog shows`)
    .toBeLessThanOrEqual(fits.visible);
  expect(fits.capBinds, 'the cap never engaged, so the fit above proves nothing').toBe(true);
});

/**
 * Under the composer's and NLDD's own bindings, CodeMirror's defaultKeymap
 * still has Cmd/Ctrl+] as indentMore: two presses on a sentence would give
 * four leading spaces, which Mattermost renders as code. On a plain line the
 * keys must change nothing.
 */
test('the browser-owned indent keys cannot corrupt the markdown', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'indent');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');
  const source = () => editor.evaluate((el: Element) => (el as { value?: string }).value ?? '');

  await editor.locator('.cm-content').click();
  await page.keyboard.type('gewoon een zin');
  await page.keyboard.press('ControlOrMeta+BracketRight');
  await page.keyboard.press('ControlOrMeta+BracketRight');
  await expect.poll(source).toBe('gewoon een zin');
});

/**
 * Nesting itself is on the toolbar. The buttons follow the editor's own
 * canIndent/canOutdent, so they are off where nesting is impossible - a plain
 * line, and the first item of a list, which has no sibling to nest under.
 */
test('the toolbar nests and un-nests a list item', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'toolbar-indent');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');
  const source = () => editor.evaluate((el: Element) => (el as { value?: string }).value ?? '');
  const indent = dialog.locator('[data-testid="fmt-indent"]');
  const outdent = dialog.locator('[data-testid="fmt-outdent"]');

  // toBeDisabled() only understands native controls, and these are custom
  // elements: the host carries the attribute but Playwright reads it as enabled.
  const isOff = (l: typeof indent) =>
    l.evaluate((el: Element) => (el as { disabled?: boolean }).disabled === true);

  await editor.locator('.cm-content').click();
  await page.keyboard.type('- eerste punt');
  // Nothing to nest under yet.
  await expect.poll(() => isOff(indent)).toBe(true);

  await page.keyboard.press('Enter');
  await page.keyboard.type('tweede punt');
  await indent.click();
  await expect.poll(source).toBe('- eerste punt\n  - tweede punt');

  await outdent.click();
  await expect.poll(source).toBe('- eerste punt\n- tweede punt');
});

/**
 * The link bar has no "Openen" button because the editor already shows one
 * beside the link the caret is in. That only holds if the badge is reachable
 * by keyboard: it is an <a> with contentEditable="false" inside an editing
 * host, and sequential focus into such an island is browser-dependent.
 */
test('the open-link badge is one Tab away from the editor', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'badge-tab');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');

  await editor.locator('.cm-content').click();
  await page.keyboard.type('[docs](https://voorbeeld.nl)');
  // NLDD redraws the badge on a Tab within some 50 ms of the last key, which
  // drops the focus (NLDD #642). Nothing in the DOM tells when that is over.
  await page.waitForTimeout(300);
  await page.keyboard.press('Tab');

  const focused = await editor.evaluate((el: Element) => {
    const active = el.shadowRoot?.activeElement;
    return {
      isBadge: active?.classList.contains('cm-link-badge') ?? false,
      label: active?.getAttribute('aria-label') ?? '',
    };
  });
  expect(focused.isBadge, 'Tab did not land on the open-link badge').toBe(true);
  expect(focused.label).toContain('voorbeeld.nl');
});

/**
 * A click inside the editor is retargeted at the shadow boundary, so the host is
 * the event target and MessageEditor's `[contenteditable]` selector misses it.
 * Only the `composedPath()` check stops the second click of a double-click being
 * forwarded to `focusFromPoint`, which would collapse the selection.
 */
test('a double-click selects the word under it', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'dblclick');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');

  await editor.locator('.cm-content').click();
  await page.keyboard.type('dubbelklik op dit woord alsjeblieft');
  await editor.locator('.cm-content').dblclick();

  const selected = await editor.evaluate(
    (el: Element) => (el.shadowRoot?.getSelection?.()?.toString() ?? ''),
  );
  expect(selected.trim(), 'a double-click left no selection').not.toBe('');
});

/**
 * Escape peels one layer per press: the link bar, then the editor itself (focus
 * lands on the toolbar), then the card. A press that closes a layer without
 * handing focus on drops a keyboard user at the top of the document (WCAG 2.4.3).
 */
test('Escape peels one layer per press and never traps the keyboard', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'escape');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');
  const editable = editor.locator('.cm-content');

  const focusIsInEditor = () =>
    editor.evaluate((el: Element) => el.shadowRoot?.activeElement?.classList.contains('cm-content') ?? false);

  // Layer 1: the link bar. Escape closes it and puts the caret back.
  await editable.click();
  await page.keyboard.press('ControlOrMeta+KeyK');
  await expect(dialog.getByLabel('URL')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog.getByLabel('URL')).toBeHidden();
  await expect(dialog).toBeVisible();
  expect(await focusIsInEditor(), 'closing the link bar dropped focus out of the editor').toBe(true);

  // Layer 2: Escape leaves the field. On a list or code line Tab indents instead
  // of moving focus, so without this the editor is a keyboard trap there.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  expect(await focusIsInEditor(), 'Escape did not release the editor').toBe(false);
  await expect(dialog.locator('[data-testid="fmt-heading"]')).toBeFocused();

  // Layer 3: outside the editor, Escape closes the card as it always did.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

/**
 * Tab nests a list item, Shift+Tab un-nests it. On a line where indentation
 * means nothing in markdown - a paragraph, where one to three leading spaces
 * are dropped and the fourth makes a code block - Tab keeps moving focus.
 */
test('Tab nests a list item and still leaves the field from a paragraph', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'tab-indent');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');
  const source = () => editor.evaluate((el: Element) => (el as { value?: string }).value ?? '');

  await editor.locator('.cm-content').click();
  await page.keyboard.type('- eerste punt');
  await page.keyboard.press('Enter');
  await page.keyboard.type('tweede punt');

  await page.keyboard.press('Tab');
  await expect.poll(source).toBe('- eerste punt\n  - tweede punt');
  await page.keyboard.press('Shift+Tab');
  await expect.poll(source).toBe('- eerste punt\n- tweede punt');

  // A paragraph: Tab is the way out, and the text is left alone.
  await page.keyboard.press('ControlOrMeta+KeyA');
  await page.keyboard.type('gewoon een zin');
  await page.keyboard.press('Tab');
  await expect.poll(source).toBe('gewoon een zin');
  await expect(dialog.locator('[data-testid="fmt-heading"]')).toBeFocused();
});

/**
 * Between the fences the spaces are payload, so Tab indents by two. On the ```
 * line it must not: four spaces there stop the line being a fence at all.
 */
test('Tab indents inside a code fence but never the fence itself', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'code-indent');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');
  const source = () => editor.evaluate((el: Element) => (el as { value?: string }).value ?? '');

  await editor.locator('.cm-content').click();
  await page.keyboard.type('```\nimport test');

  await page.keyboard.press('Tab');
  await expect.poll(source).toBe('```\n  import test');
  await page.keyboard.press('Shift+Tab');
  await expect.poll(source).toBe('```\nimport test');

  // Nothing left to remove: Shift+Tab is the way back out rather than a no-op.
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.locator('[data-testid="fmt-heading"]')).not.toBeFocused();
  expect(
    await editor.evaluate(
      (el: Element) => el.shadowRoot?.activeElement?.classList.contains('cm-content') ?? false,
    ),
  ).toBe(false);

  // Back on the opening fence line, Tab leaves the field and the text alone.
  await editor.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('Tab');
  await expect.poll(source).toBe('```\nimport test');
  await expect(dialog.locator('[data-testid="fmt-heading"]')).toBeFocused();
});

test('finds an emoji by its Dutch name and sends the emoji itself', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'dutch-emoji');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');
  const source = () => editor.evaluate((el: Element) => (el as { value?: string }).value ?? '');

  await editor.locator('.cm-content').click();
  // The list loads in the background, and is searched on the next key.
  await expect(async () => {
    await page.keyboard.press('ControlOrMeta+KeyA');
    await page.keyboard.type('Top :bedankt');
    await expect(dialog.getByRole('option').first()).toContainText('pray', { timeout: 1_000 });
  }).toPass();
  await letTypeaheadTakeKeys(page);
  await page.keyboard.press('Enter');
  await expect.poll(source).toBe('Top \u{1F64F} ');
});

/**
 * A `:` inside a code block used to open the emoji list, and Tab - which now
 * indents there - would have committed a pick into code that Mattermost renders
 * literally.
 */
test('no emoji typeahead inside a code block', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'code-emoji');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');
  const source = () => editor.evaluate((el: Element) => (el as { value?: string }).value ?? '');

  await editor.locator('.cm-content').click();
  await page.keyboard.type('let x = 1 :smi');
  await expect(dialog.getByRole('listbox')).toBeVisible();

  await page.keyboard.press('ControlOrMeta+KeyA');
  await page.keyboard.type('```\nlet x = 1 :smi');
  await expect(dialog.getByRole('listbox')).toBeHidden();

  await page.keyboard.press('Tab');
  await expect.poll(source).toBe('```\n  let x = 1 :smi');
});

test('a smiley stays as typed inside a code block', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'code-kaomoji');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');
  const source = () => editor.evaluate((el: Element) => (el as { value?: string }).value ?? '');

  await editor.locator('.cm-content').click();
  await page.keyboard.type('mooi :) ');
  await expect.poll(source).toBe('mooi \u{1F642} ');

  await page.keyboard.press('ControlOrMeta+KeyA');
  await page.keyboard.type('```\nprint(":) ok")\nx = :) \n');
  await expect.poll(source).toBe('```\nprint(":) ok")\nx = :) \n');
});

/**
 * syntax="hidden" keeps the opening fence line as the head of the block, with
 * only its backticks gone: the language stays as a label. With the caret in the
 * block the backticks come back, so what you edit is the markdown as it is.
 */
test('a code block keeps its language as a label once its fences are hidden', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'fence-label');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');

  const head = () =>
    editor.evaluate((el: Element) => {
      const line = el.shadowRoot?.querySelector('.cm-content .cm-line');
      return {
        label: line?.querySelector('.cm-md-code-language')?.textContent ?? null,
        backticks: line?.textContent?.includes('```') ?? false,
      };
    });

  await editor.locator('.cm-content').click();
  await page.keyboard.insertText('```python\nprint("hi")\n```\n\nerna');
  await expect.poll(head).toEqual({ label: 'python', backticks: false });

  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect.poll(head).toMatchObject({ backticks: true });
});

/**
 * A hidden fence line is no line at all to the arrow keys, so a caret walking
 * down must still reach every line of the document - the block reveals its
 * fences the moment the caret enters it.
 */
test('every line of a code block is reachable with the arrow keys', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'fence-nav');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');

  const caretLine = () =>
    editor.evaluate((el: Element) => {
      const { state } = (el as unknown as { view: { state: EditorState } }).view;
      return state.doc.lineAt(state.selection.main.head).number;
    });

  await editor.locator('.cm-content').click();
  await page.keyboard.insertText('Voor\n\n```\ncode\n```\n\n```\n```\n\nNa');
  await page.keyboard.press('ControlOrMeta+Home');
  await expect.poll(caretLine).toBe(1);

  const walked: number[] = [];
  for (let i = 0; i < 9; i++) {
    await page.keyboard.press('ArrowDown');
    walked.push(await caretLine());
  }
  expect(walked).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

/**
 * The toolbar collapses its groups into the "Meer" menu one at a time, driven
 * by a container query on the toolbar's own width. Between the first and the
 * second step the inline insert group is already hidden while only one rule
 * reveals the menu trigger, so a plausible-looking CSS cleanup can leave link,
 * bijlage and emoji reachable from nowhere.
 */
test('link, bijlage and emoji stay reachable at every composer width', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'widths');
  const toolbar = dialog.locator('[role="toolbar"][aria-label="Opmaak"]');
  await expect(toolbar).toBeVisible();

  // The container query keys on the toolbar slot, not the viewport, so drive it
  // directly - the alternative is guessing which viewport yields which slot.
  const slot = dialog.locator('.composer-toolbar-slot');
  for (const width of [700, 576, 500, 460, 400, 320]) {
    await slot.evaluate((el: HTMLElement, w: number) => {
      el.style.width = `${w}px`;
      el.style.flex = '0 0 auto';
    }, width);

    const inlineLink = toolbar.locator('[data-testid="fmt-link"]');
    const more = toolbar.locator('[data-testid="fmt-more"]');
    const inlineVisible = await inlineLink.isVisible();
    if (!inlineVisible) {
      await expect(more, `at ${width}px neither the inline link button nor "Meer" is visible`)
        .toBeVisible();
    }
    expect(inlineVisible || (await more.isVisible()),
      `link unreachable at a toolbar width of ${width}px`).toBe(true);
  }

  await slot.evaluate((el: HTMLElement) => {
    el.style.width = '';
    el.style.flex = '';
  });
});

/**
 * Both composer popups are `position: fixed` and have to be placed in viewport
 * coordinates. The emoji list was computed in document coordinates and landed
 * the page's scroll offset too low - invisible on any card long enough to
 * scroll.
 *
 * It only shows up on a scrolled page, so the assertion on the scroll offset is part of
 * the test: without it this proves nothing. Verified by reverting the fix -
 * the list then lands at y=753 in a 720px viewport.
 */
test('the emoji list and the picker stay on screen when the page is scrolled', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'popup-place');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');

  await scrollPageTo(page, 400);
  const scrolled = Math.round(await scrollTop(page));
  expect(scrolled, 'the page did not scroll, so this test cannot see the bug').toBeGreaterThan(0);

  const onScreen = (sel: string) =>
    page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        fits: r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth,
        rect: `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)} in ${window.innerWidth}x${window.innerHeight}`,
      };
    }, sel);

  await editor.locator('.cm-content').click();
  await page.keyboard.type('hoi :smi');
  await expect(dialog.getByRole('listbox')).toBeVisible();
  // The list lives in the editor's shadow root, out of reach of querySelector.
  const pop = await dialog.getByRole('listbox').boundingBox();
  const viewport = page.viewportSize();
  if (!pop || !viewport) throw new Error('no layout');
  expect(
    pop.y >= 0 && pop.y + pop.height <= viewport.height && pop.x >= 0 && pop.x + pop.width <= viewport.width,
    `suggestion list ${JSON.stringify(pop)}`,
  ).toBe(true);

  // On screen is not enough: a list clamped back into the viewport can be
  // visible and still nowhere near the caret.
  const caretBottom = await editor.evaluate(
    (el: Element) =>
      (el as unknown as { getSelection: () => { rect: DOMRect | null } }).getSelection().rect?.bottom ?? null,
  );
  if (caretBottom === null) throw new Error('no caret rect');
  expect(Math.round(pop.y - caretBottom), 'the suggestion list is not under the caret').toBeLessThan(20);

  await page.keyboard.press('Escape');
  await dialog.locator('[data-testid="fmt-emoji"]').click();
  await expect(dialog.getByRole('dialog', { name: 'Emoji kiezen' })).toBeVisible();
  const picker = await onScreen('[class*="_emojiPop_"]');
  expect(picker?.fits, `picker ${picker?.rect}`).toBe(true);

  // And it hangs off its own button, not off the far edge of the composer.
  const [popRight, buttonRight] = await page.evaluate(() => [
    document.querySelector('[class*="_emojiPop_"]')?.getBoundingClientRect().right ?? -1,
    document.querySelector('[data-testid="fmt-emoji"]')?.getBoundingClientRect().right ?? -2,
  ]);
  expect(popRight).toBeCloseTo(buttonRight, 0);
});

/**
 * `r` puts the caret in the reply field. On a long card that field is far below
 * the fold, and focus alone does not move the page - CodeMirror scrolls its own
 * inner scroller, not the dialog's. Measured before the fix: focused, and at
 * y=1641 in an 801px window.
 */
test('r scrolls the reply field into view on a long card', async ({ page }) => {
  await login(page);
  const long = Array.from({ length: 60 }, (_, i) => `Regel ${i} van een lang bericht.`).join('\n\n');
  const dialog = await seedCardAndOpenComposer(page, 'reply-scroll', long);
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');

  // Back to the top of the card, the way it opens.
  await page.evaluate(() =>
    document.querySelector('nldd-window')?.shadowRoot?.querySelector('dialog')?.scrollTo(0, 0),
  );
  const before = await editor.evaluate((el: Element) => el.getBoundingClientRect().top);
  expect(before, 'the seeded card is too short for this test to mean anything').toBeGreaterThan(
    await page.evaluate(() => window.innerHeight),
  );

  await page.keyboard.press('r');
  await expect
    .poll(() =>
      editor.evaluate((el: Element) => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.top <= window.innerHeight;
      }),
    )
    .toBe(true);
  expect(
    await editor.evaluate(
      (el: Element) => el.shadowRoot?.activeElement?.classList.contains('cm-content') ?? false,
    ),
  ).toBe(true);
});

/**
 * Escape closes the link bar from anywhere in it. The handler used to sit on
 * the URL field alone, so one Tab to "Toevoegen" and Escape closed the card.
 */
test('Escape closes the link bar from its buttons too', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'linkbar-escape');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');

  await editor.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+KeyK');
  await expect(dialog.getByLabel('URL')).toBeVisible();

  await page.keyboard.press('Tab');
  await expect(dialog.locator('[data-testid="linkbar-apply"]')).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(dialog.getByLabel('URL')).toBeHidden();
  await expect(dialog).toBeVisible();
});

/**
 * Starting a list or a quote on an empty composer. NLDD's own commands skip a
 * blank line on purpose - `mapSelectedLines` leaves it untouched so a multi-line
 * selection does not get `- ` on its empty lines - and on an empty document that
 * is the only line, so the button did nothing at all.
 */
test('the list and quote buttons work on an empty line', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'blank-line-format');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');
  const source = () => editor.evaluate((el: Element) => (el as { value?: string }).value ?? '');

  for (const [testid, marker] of [
    ['fmt-bulletList', '- '],
    ['fmt-orderedList', '1. '],
    ['fmt-blockquote', '> '],
  ] as const) {
    // The user's route to an empty document, not a fresh one: select all, delete.
    await editor.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+KeyA');
    await page.keyboard.press('Backspace');
    await expect.poll(source).toBe('');

    await dialog.locator(`[data-testid="${testid}"]`).click();
    await expect.poll(source, { message: `${testid} did nothing` }).toBe(marker);

    // And the caret is behind the marker, ready to type.
    await page.keyboard.type('tekst');
    await expect.poll(source).toBe(`${marker}tekst`);

    // The second click still goes to the design system's own toggle: the line
    // is no longer blank, so the shortcut above must not claim it.
    await dialog.locator(`[data-testid="${testid}"]`).click();
    await expect.poll(source).toBe('tekst');
  }
});

/**
 * Switching between line markers, and getting rid of one. Both routes went
 * through NLDD's commands, which are built for a selection over several lines:
 * bullet -> ordered on a marker with no text behind it emptied the line, and
 * the task toggle dropped only the checkbox, leaving a bullet behind.
 */
test('the line-marker buttons switch and toggle off', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'marker-switch');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');
  const source = () => editor.evaluate((el: Element) => (el as { value?: string }).value ?? '');
  const press = (id: string) => dialog.locator(`[data-testid="${id}"]`).click();

  const clear = async () => {
    await editor.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+KeyA');
    await page.keyboard.press('Backspace');
    await expect.poll(source).toBe('');
  };

  // A marker with nothing behind it switches type rather than disappearing.
  await clear();
  await press('fmt-bulletList');
  await expect.poll(source).toBe('- ');
  await press('fmt-orderedList');
  await expect.poll(source).toBe('1. ');
  await press('fmt-todo');
  await expect.poll(source).toBe('- [ ] ');
  await press('fmt-todo');
  await expect.poll(source).toBe('');

  // The task button is one toggle: off takes the bullet with it.
  await clear();
  await page.keyboard.type('taak');
  await press('fmt-todo');
  await expect.poll(source).toBe('- [ ] taak');
  await press('fmt-todo');
  await expect.poll(source).toBe('taak');

  // And typing lands behind the marker, not in front of it.
  await clear();
  await press('fmt-todo');
  await page.keyboard.type('nieuw');
  await expect.poll(source).toBe('- [ ] nieuw');

  // A code block is three lines, and the caret belongs on the middle one - on
  // the opening fence the first keystroke would stop it being a fence.
  await clear();
  await press('fmt-codeBlock');
  await page.keyboard.type('const a = 1;');
  await expect.poll(source).toBe('```\nconst a = 1;\n```');
});

/**
 * The paperclip exists only where the composer passes `on-attach` down to the
 * toolbar - the prop's presence *is* the button. Nothing else asserts that hop,
 * so dropping the binding would take the file picker with it while drag-and-drop
 * kept working, which is exactly the kind of loss that looks healthy.
 */
test('the reply composer offers a paperclip', async ({ page }) => {
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'attach-button');
  const toolbar = dialog.locator('[role="toolbar"][aria-label="Opmaak"]');
  await expect(toolbar.locator('[data-testid="fmt-attach"]')).toBeVisible();
});

test('the composer spell-checks prose but not code, and follows the setting', async ({ page }) => {
  await login(page);
  const settings = await (await page.context().request.get('/api/settings')).json();
  expect(settings.spellcheck_enabled).toBe(true);
  const dialog = await seedCardAndOpenComposer(page, 'spellcheck');
  const content = dialog.locator('waggle-text-editor .cm-content');

  await expect(content).toHaveAttribute('spellcheck', 'true');
  // NLDD's choice since 0.8.94: autocorrect and autocapitalize follow the
  // user's own settings, with or without spell check.
  await expect(content).toHaveAttribute('autocorrect', 'on');
  await expect(content).toHaveAttribute('autocapitalize', 'sentences');
  await content.click();
  await page.keyboard.type('roep `fetchAll()` aan');
  await expect(content.locator('[spellcheck="false"]')).toContainText('fetchAll()');

  const request = page.context().request;
  expect((await request.put('/api/settings', { data: { spellcheck_enabled: false } })).ok()).toBe(true);
  try {
    const cardId = await findCardIdBySourceId(request, `e2e-src-spellcheck-${process.pid}`);
    await page.goto('/leeslijst');
    await page.locator(`nldd-card[data-card-id="${cardId}"]`).click();
    const off = page.locator('nldd-window waggle-text-editor .cm-content');
    await expect(off).toHaveAttribute('spellcheck', 'false');
    await expect(off).toHaveAttribute('autocorrect', 'on');
    await off.click();
    await page.keyboard.type('roep `fetchAll()` aan, @sam');
    await expect(off).toContainText('@sam');
    await expect(off.locator('[spellcheck="true"]')).toHaveCount(0);
  } finally {
    await request.put('/api/settings', { data: { spellcheck_enabled: true } });
  }
});

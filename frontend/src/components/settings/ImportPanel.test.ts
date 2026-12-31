import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount, type ComponentMountingOptions } from '@vue/test-utils';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import ImportPanel from './ImportPanel.vue';
import * as meApi from '../../api/me';

// ImportPanel calls useQueryClient() to invalidate queries after a successful
// import. Tests need to provide a QueryClient via VueQueryPlugin.
function mountPanel(options: ComponentMountingOptions<typeof ImportPanel> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return mount(ImportPanel, {
    ...options,
    global: {
      ...(options.global ?? {}),
      plugins: [
        ...(options.global?.plugins ?? []),
        [VueQueryPlugin, { queryClient }],
      ],
    },
  });
}

// nldd-file-field is stubbed as a bare HTMLElement, so a pick or a drop is its
// `change` event, dispatched on the element that carries the handler.
async function chooseFile(wrapper: ReturnType<typeof mountPanel>, files: File[]) {
  wrapper.find('nldd-file-field').element.dispatchEvent(
    new CustomEvent('change', { detail: { files } }),
  );
  // handleFile() awaits File.text(), so let the microtask settle.
  await new Promise((r) => setTimeout(r, 0));
  await wrapper.vm.$nextTick();
}

function plainBundle(name: string) {
  return new File(
    [JSON.stringify({ format_version: 1, encrypted: false, exported_at: 'x', data: { cards: [], settings: {} } })],
    name,
    { type: 'application/json' },
  );
}

function startDisabled(wrapper: ReturnType<typeof mountPanel>): boolean {
  const disabled = wrapper.find('nldd-button[appearance="primary"]').attributes('disabled');
  return disabled === '' || disabled === 'true';
}

// Same stub caveat: `invalid` lands as an attribute string here.
function fileFieldInvalid(wrapper: ReturnType<typeof mountPanel>): boolean {
  const attr = wrapper.find('nldd-file-field').attributes('invalid');
  return attr === '' || attr === 'true';
}

describe('ImportPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders step 1 with a JSON file field and mode radios', () => {
    const wrapper = mountPanel( { props: { mode: 'settings' } });
    const field = wrapper.find('nldd-file-field');
    expect(field.attributes('accept')).toBe('.json,application/json');
    expect(field.attributes('variant')).toBe('area');
    expect(field.attributes('multiple')).toBeUndefined();
    // nldd-form-field hands its label to the inner input as its accessible name;
    // e2e specs locate the input via getByLabel('Exportbestand', { exact: true }).
    expect(field.element.closest('nldd-form-field')!.getAttribute('label')).toBe('Exportbestand');
    expect(fileFieldInvalid(wrapper)).toBe(false);
    expect(startDisabled(wrapper)).toBe(true);
    // Two nldd-radio-button-field elements for merge/replace
    const radios = wrapper.findAll('nldd-radio-button-field');
    expect(radios.length).toBe(2);
    expect(radios[0].attributes('value')).toBe('merge');
    expect(radios[1].attributes('value')).toBe('replace');
  });

  it('accepts a chosen or dropped Waggle export and enables Start import', async () => {
    const wrapper = mountPanel( { props: { mode: 'settings' } });
    await chooseFile(wrapper, [plainBundle('gesleept.json')]);

    expect(startDisabled(wrapper)).toBe(false);
    expect(fileFieldInvalid(wrapper)).toBe(false);
    expect(wrapper.find('nldd-banner[variant="critical"]').exists()).toBe(false);
  });

  it('marks the field invalid with its message for a non-JSON file', async () => {
    const wrapper = mountPanel( { props: { mode: 'settings' } });
    await chooseFile(wrapper, [new File(['this is not json'], 'kapot.json', { type: 'application/json' })]);

    expect(fileFieldInvalid(wrapper)).toBe(true);
    expect(wrapper.find('nldd-file-field').attributes('unmet')).toBe('import-file-error');
    expect(wrapper.find('#import-file-error').text()).toBe('Het bestand is geen geldige JSON.');
    expect(wrapper.find('nldd-banner[variant="critical"]').exists()).toBe(false);
    expect(startDisabled(wrapper)).toBe(true);
  });

  it('rejects a valid JSON file that is not a Waggle export', async () => {
    const wrapper = mountPanel( { props: { mode: 'settings' } });
    await chooseFile(wrapper, [new File([JSON.stringify({ foo: 'bar', items: [1, 2, 3] })], 'random.json', { type: 'application/json' })]);

    expect(fileFieldInvalid(wrapper)).toBe(true);
    expect(wrapper.find('#import-file-error').text()).toBe('Dit lijkt geen Waggle-export.');
    expect(startDisabled(wrapper)).toBe(true);
  });

  it('drops the error once a valid file replaces a rejected one', async () => {
    const wrapper = mountPanel( { props: { mode: 'settings' } });
    await chooseFile(wrapper, [new File(['this is not json'], 'kapot.json', { type: 'application/json' })]);
    await chooseFile(wrapper, [plainBundle('goed.json')]);

    expect(fileFieldInvalid(wrapper)).toBe(false);
    expect(wrapper.find('nldd-file-field').attributes('unmet')).toBeUndefined();
    expect(wrapper.find('#import-file-error').text()).toBe('');
    expect(startDisabled(wrapper)).toBe(false);
  });

  it('forgets the bundle when the field is cleared', async () => {
    const wrapper = mountPanel( { props: { mode: 'settings' } });
    await chooseFile(wrapper, [new File(
      [JSON.stringify({ format_version: 1, encrypted: true, cipher: 'aes-256-gcm', nonce: 'AAAAAAAAAAAAAAAA', ciphertext: 'abc' })],
      'waggle-encrypted.json',
      { type: 'application/json' },
    )]);
    expect(wrapper.find('nldd-password-field').exists()).toBe(true);

    await chooseFile(wrapper, []);

    expect(startDisabled(wrapper)).toBe(true);
    expect(wrapper.find('nldd-password-field').exists()).toBe(false);
  });

  it('starts over with an empty field after finishing the import', async () => {
    vi.spyOn(meApi, 'importData').mockResolvedValue({
      dry_run: true, mode: 'merge',
      cards: { added: 1, skipped_existing: 0 },
      drafts: { added: 0, skipped_existing: 0, schedule_expired: 0 },
      scheduled: { added: 0, skipped_existing: 0, schedule_expired: 0 },
      notes: 0,
      settings_diff: [], settings_applied: [], replaced_existing: null,
    });

    const wrapper = mountPanel( { props: { mode: 'settings' } });
    await chooseFile(wrapper, [plainBundle('oud-bestand.json')]);
    const firstField = wrapper.find('nldd-file-field').element;

    // Walk the wizard: select -> dry-run preview -> import -> done.
    await wrapper.find('nldd-button[appearance="primary"]').trigger('click');
    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();
    await wrapper.find('nldd-button[appearance="primary"]').trigger('click');
    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();

    // Done step -> "Sluiten" resets the wizard back to select.
    await wrapper.find('nldd-button[appearance="primary"]').trigger('click');
    await wrapper.vm.$nextTick();

    // A file input cannot be emptied from outside, so the field is a new element.
    expect(wrapper.find('nldd-file-field').element).not.toBe(firstField);
    expect(startDisabled(wrapper)).toBe(true);
  });

  it('keeps the chosen file when going back from the preview', async () => {
    vi.spyOn(meApi, 'importData').mockResolvedValue({
      dry_run: true, mode: 'merge',
      cards: { added: 1, skipped_existing: 0 },
      drafts: { added: 0, skipped_existing: 0, schedule_expired: 0 },
      scheduled: { added: 0, skipped_existing: 0, schedule_expired: 0 },
      notes: 0,
      settings_diff: [], settings_applied: [], replaced_existing: null,
    });

    const wrapper = mountPanel( { props: { mode: 'settings' } });
    await chooseFile(wrapper, [plainBundle('blijft.json')]);
    const field = wrapper.find('nldd-file-field').element;

    await wrapper.find('nldd-button[appearance="primary"]').trigger('click');
    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();
    await wrapper.find('nldd-button[appearance="neutral-base"]').trigger('click');
    await wrapper.vm.$nextTick();

    // The same element, so it still shows the file the bundle came from.
    expect(wrapper.find('nldd-file-field').element).toBe(field);
    expect(startDisabled(wrapper)).toBe(false);
  });

  it('selecting plain bundle file then "Start import" calls dry-run import', async () => {
    vi.spyOn(meApi, 'importData').mockResolvedValue({
      dry_run: true, mode: 'merge',
      cards: { added: 2, skipped_existing: 0 },
      drafts: { added: 0, skipped_existing: 0, schedule_expired: 0 },
      scheduled: { added: 0, skipped_existing: 0, schedule_expired: 0 },
      notes: 0,
      settings_diff: [], settings_applied: [], replaced_existing: null,
    });

    const wrapper = mountPanel( { props: { mode: 'settings' } });
    await chooseFile(wrapper, [plainBundle('waggle-export.json')]);

    // Select merge (already default, but be explicit) - dispatch on the group
    const group = wrapper.find('nldd-radio-button-group');
    group.element.dispatchEvent(
      new CustomEvent('change', { detail: { value: 'merge' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();

    const startBtn = wrapper.find('nldd-button[appearance="primary"]');
    await startBtn.trigger('click');

    await new Promise((r) => setTimeout(r, 0));

    expect(meApi.importData).toHaveBeenCalledWith(
      expect.objectContaining({ dryRun: true, mode: 'merge' }),
    );
  });

  // Picks an encrypted bundle so the recovery-key field renders.
  async function selectEncryptedBundle(wrapper: ReturnType<typeof mountPanel>) {
    const file = new File(
      [JSON.stringify({ format_version: 1, encrypted: true, cipher: 'aes-256-gcm', nonce: 'AAAAAAAAAAAAAAAA', ciphertext: 'abc' })],
      'waggle-encrypted.json',
      { type: 'application/json' },
    );
    await chooseFile(wrapper, [file]);
  }

  function problem(type: string, detail: string) {
    return new meApi.ApiError(400, { type, title: detail, status: 400, detail }, detail);
  }

  // nldd-password-field is stubbed as a bare HTMLElement, so the `invalid`
  // binding lands as an attribute string ("" / "true" vs absent / "false")
  // where it is a boolean property in the browser.
  function recoveryKeyInvalid(wrapper: ReturnType<typeof mountPanel>): boolean {
    const attr = wrapper.find('nldd-password-field').attributes('invalid');
    return attr === '' || attr === 'true';
  }

  it('shows recovery-key field when bundle is encrypted', async () => {
    const wrapper = mountPanel( { props: { mode: 'settings' } });
    await selectEncryptedBundle(wrapper);

    const field = wrapper.find('nldd-password-field');
    expect(field.exists()).toBe(true);
    // The e2e spec fills #import-recovery-key; nldd-form-field preserves a
    // consumer-set input-id and forwards it to the inner native <input>.
    expect(field.attributes('input-id')).toBe('import-recovery-key');
  });

  it('puts a decryption failure on the recovery-key field, not in the banner', async () => {
    vi.spyOn(meApi, 'importData').mockRejectedValue(
      problem('https://waggle.example/problems/decryption-failed', 'Ontsleutelen mislukt'),
    );

    const wrapper = mountPanel( { props: { mode: 'settings' } });
    await selectEncryptedBundle(wrapper);

    await wrapper.find('nldd-button[appearance="primary"]').trigger('click');
    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();

    expect(wrapper.find('#import-recovery-key-error').text()).toBe('De herstelcode klopt niet.');
    expect(recoveryKeyInvalid(wrapper)).toBe(true);
    expect(wrapper.find('nldd-banner[variant="critical"]').exists()).toBe(false);

    // Typing clears the field error. Dispatch on the element that carries the
    // handler: events do not reliably bubble through an nldd-* ancestor in happy-dom.
    wrapper.find('nldd-password-field').element.dispatchEvent(
      new CustomEvent('input', { detail: { value: 'nieuwe-code' } }),
    );
    await wrapper.vm.$nextTick();

    expect(wrapper.find('#import-recovery-key-error').text()).toBe('');
    expect(recoveryKeyInvalid(wrapper)).toBe(false);
  });

  it('keeps an unrelated import error in the banner', async () => {
    vi.spyOn(meApi, 'importData').mockRejectedValue(
      problem('https://waggle.example/problems/import-failed', 'De bundel is onleesbaar.'),
    );

    const wrapper = mountPanel( { props: { mode: 'settings' } });
    await selectEncryptedBundle(wrapper);

    await wrapper.find('nldd-button[appearance="primary"]').trigger('click');
    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();

    expect(wrapper.find('nldd-banner[variant="critical"]').attributes('text'))
      .toBe('De bundel is onleesbaar.');
    expect(wrapper.find('#import-recovery-key-error').text()).toBe('');
    expect(recoveryKeyInvalid(wrapper)).toBe(false);
  });

  it('shows preview counts in step 2 after successful dry-run', async () => {
    vi.spyOn(meApi, 'importData').mockResolvedValue({
      dry_run: true, mode: 'merge',
      cards: { added: 47, skipped_existing: 3 },
      drafts: { added: 0, skipped_existing: 0, schedule_expired: 0 },
      scheduled: { added: 0, skipped_existing: 0, schedule_expired: 0 },
      notes: 0,
      settings_diff: [{ key: 'theme', current: 'system', in_bundle: 'dark' }],
      settings_applied: [], replaced_existing: null,
    });

    const wrapper = mountPanel( { props: { mode: 'settings' } });
    await chooseFile(wrapper, [plainBundle('f.json')]);

    const startBtn = wrapper.find('nldd-button[appearance="primary"]');
    await startBtn.trigger('click');

    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();

    expect(wrapper.text()).toContain('47 kaarten worden toegevoegd');
    expect(wrapper.text()).toContain('3 bestaan al');
    // Setting-keys worden gehumaniseerd: theme -> Thema, light -> Licht, dark -> Donker.
    expect(wrapper.text()).toContain('Thema');
    expect(wrapper.find('nldd-table nldd-text-cell[text="Donker"]').exists()).toBe(true);

    // The row checkbox must be reachable by the name a user sees, not by the
    // raw settings key: accessible-label overrides the neighbouring <label>.
    const rowCheckbox = wrapper.find('nldd-table nldd-checkbox');
    expect(rowCheckbox.attributes('accessible-label')).toBe('Toepassen: Thema');

    expect(wrapper.find('nldd-table label').attributes('for')).toBe(rowCheckbox.attributes('id'));
    const before = rowCheckbox.attributes('checked');
    rowCheckbox.element.dispatchEvent(new CustomEvent('change', { detail: { checked: before !== 'true' } }));
    await wrapper.vm.$nextTick();
    expect(rowCheckbox.attributes('checked')).not.toBe(before);
    rowCheckbox.element.dispatchEvent(new CustomEvent('change', { detail: { checked: before === 'true' } }));
    await wrapper.vm.$nextTick();
    expect(rowCheckbox.attributes('checked')).toBe(before);
  });

  it('replace mode shows warning in preview', async () => {
    vi.spyOn(meApi, 'importData').mockResolvedValue({
      dry_run: true, mode: 'replace',
      cards: { added: 47, skipped_existing: 0 },
      drafts: { added: 0, skipped_existing: 0, schedule_expired: 0 },
      scheduled: { added: 0, skipped_existing: 0, schedule_expired: 0 },
      notes: 0,
      settings_diff: [], settings_applied: [],
      replaced_existing: { cards: 12, drafts: 0, scheduled: 0, notes: 0, settings: 1 },
    });

    const wrapper = mountPanel( { props: { mode: 'settings' } });
    await chooseFile(wrapper, [plainBundle('f.json')]);

    const group = wrapper.find('nldd-radio-button-group');
    group.element.dispatchEvent(
      new CustomEvent('change', { detail: { value: 'replace' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();

    const startBtn = wrapper.find('nldd-button[appearance="primary"]');
    await startBtn.trigger('click');

    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();

    const banner = wrapper.find('nldd-banner[variant="critical"]');
    expect(banner.exists()).toBe(true);
    expect(banner.attributes('text')).toMatch(/12.*items/i);
  });

  it('replace step 2 keeps Importeer disabled until vervang alles is typed, in any case', async () => {
    vi.spyOn(meApi, 'importData').mockResolvedValue({
      dry_run: true, mode: 'replace',
      cards: { added: 1, skipped_existing: 0 },
      drafts: { added: 0, skipped_existing: 0, schedule_expired: 0 },
      scheduled: { added: 0, skipped_existing: 0, schedule_expired: 0 },
      notes: 0,
      settings_diff: [], settings_applied: [],
      replaced_existing: { cards: 0, drafts: 0, scheduled: 0, notes: 0, settings: 1 },
    });

    const wrapper = mountPanel( { props: { mode: 'settings' } });
    await chooseFile(wrapper, [plainBundle('f.json')]);

    const group = wrapper.find('nldd-radio-button-group');
    group.element.dispatchEvent(
      new CustomEvent('change', { detail: { value: 'replace' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();

    const startBtn = wrapper.find('nldd-button[appearance="primary"]');
    await startBtn.trigger('click');

    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();

    // Find the Importeer button - it's the destructive variant
    const importBtn = wrapper.find('nldd-button[appearance="destructive"]');
    // disabled should be truthy ("" or "true")
    const disabledAttr = importBtn.attributes('disabled');
    expect(disabledAttr === '' || disabledAttr === 'true').toBe(true);

    // Type the confirm text. nldd-text-field is a Lit web-component;
    // dispatch a CustomEvent on the host so the @input handler reads
    // detail.value (matches the production binding).
    const confirmInput = wrapper.find('#replace-confirm-input');
    expect(confirmInput.element.closest('nldd-form-field')!.getAttribute('label')).toBe(
      'Typ "vervang alles" om te bevestigen.',
    );
    confirmInput.element.dispatchEvent(
      new CustomEvent('input', { detail: { value: 'Vervang Alles' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();

    // After typing, disabled should be absent or "false"
    const disabledAfter = wrapper.find('nldd-button[appearance="destructive"]').attributes('disabled');
    expect(disabledAfter === undefined || disabledAfter === 'false').toBe(true);
  });
});

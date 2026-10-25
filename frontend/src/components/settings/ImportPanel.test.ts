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

describe('ImportPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders step 1 with file input and mode radios', () => {
    const wrapper = mountPanel( { props: { mode: 'settings' } });
    const fileInput = wrapper.find('input[type="file"]');
    expect(fileInput.exists()).toBe(true);
    // Stable accessible name: e2e specs locate this input via
    // getByLabel(/bestand selecteren/i); keep it findable.
    expect(fileInput.attributes('aria-label')).toBe('Bestand selecteren');
    // Two nldd-radio-button-field elements for merge/replace
    const radios = wrapper.findAll('nldd-radio-button-field');
    expect(radios.length).toBe(2);
    expect(radios[0].attributes('value')).toBe('merge');
    expect(radios[1].attributes('value')).toBe('replace');
  });

  it('shows the selected filename after choosing a file', async () => {
    const wrapper = mountPanel( { props: { mode: 'settings' } });
    const fileInput = wrapper.find('input[type="file"]');
    const file = new File(
      [JSON.stringify({ format_version: 1, encrypted: false, exported_at: 'x', data: { cards: [], settings: {} } })],
      'mijn-backup.json',
      { type: 'application/json' },
    );
    Object.defineProperty(fileInput.element, 'files', { value: [file], configurable: true });
    await fileInput.trigger('change');
    await wrapper.vm.$nextTick();

    expect(wrapper.text()).toContain('mijn-backup.json');
  });

  it('accepts a dropped JSON file: shows its name and enables Start import', async () => {
    const wrapper = mountPanel( { props: { mode: 'settings' } });
    const zone = wrapper.find('[data-testid="import-dropzone"]');
    expect(zone.exists()).toBe(true);

    const file = new File(
      [JSON.stringify({ format_version: 1, encrypted: false, exported_at: 'x', data: { cards: [], settings: {} } })],
      'gesleept.json',
      { type: 'application/json' },
    );
    await zone.trigger('drop', { dataTransfer: { files: [file] } });
    // handleFile() awaits File.text(), so let the microtask settle.
    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();

    expect(wrapper.text()).toContain('gesleept.json');
    const startBtn = wrapper.find('nldd-button[appearance="primary"]');
    const disabled = startBtn.attributes('disabled');
    expect(disabled === undefined || disabled === 'false').toBe(true);
  });

  it('shows an error and keeps Start import disabled for a non-JSON file', async () => {
    const wrapper = mountPanel( { props: { mode: 'settings' } });
    const zone = wrapper.find('[data-testid="import-dropzone"]');
    const file = new File(['this is not json'], 'kapot.json', { type: 'application/json' });
    await zone.trigger('drop', { dataTransfer: { files: [file] } });
    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();

    // The message is a text attribute on nldd-banner now, not slotted content.
    expect(wrapper.find('nldd-banner[variant="critical"]').attributes('text'))
      .toBe('Het bestand is geen geldige JSON.');
    const startBtn = wrapper.find('nldd-button[appearance="primary"]');
    const disabled = startBtn.attributes('disabled');
    expect(disabled === '' || disabled === 'true').toBe(true);
  });

  it('rejects a valid JSON file that is not a Waggle export', async () => {
    const wrapper = mountPanel( { props: { mode: 'settings' } });
    const zone = wrapper.find('[data-testid="import-dropzone"]');
    const file = new File([JSON.stringify({ foo: 'bar', items: [1, 2, 3] })], 'random.json', { type: 'application/json' });
    await zone.trigger('drop', { dataTransfer: { files: [file] } });
    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();

    expect(wrapper.find('nldd-banner[variant="critical"]').attributes('text'))
      .toBe('Dit lijkt geen Waggle-export.');
    const startBtn = wrapper.find('nldd-button[appearance="primary"]');
    const disabled = startBtn.attributes('disabled');
    expect(disabled === '' || disabled === 'true').toBe(true);
  });

  it('clears the chosen filename after finishing and returning to select', async () => {
    vi.spyOn(meApi, 'importData').mockResolvedValue({
      dry_run: true, mode: 'merge',
      cards: { added: 1, skipped_existing: 0 },
      drafts: { added: 0, skipped_existing: 0, schedule_expired: 0 },
      scheduled: { added: 0, skipped_existing: 0, schedule_expired: 0 },
      notes: 0,
      settings_diff: [], settings_applied: [], replaced_existing: null,
    });

    const wrapper = mountPanel( { props: { mode: 'settings' } });
    const fileInput = wrapper.find('input[type="file"]');
    const file = new File(
      [JSON.stringify({ format_version: 1, encrypted: false, exported_at: 'x', data: { cards: [], settings: {} } })],
      'oud-bestand.json',
    );
    Object.defineProperty(fileInput.element, 'files', { value: [file], configurable: true });
    await fileInput.trigger('change');
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain('oud-bestand.json');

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

    expect(wrapper.find('[data-testid="import-dropzone"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain('oud-bestand.json');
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
    const fileInput = wrapper.find('input[type="file"]');
    const file = new File(
      [JSON.stringify({ format_version: 1, encrypted: false, exported_at: 'x', data: { cards: [], settings: {} } })],
      'waggle-export.json',
      { type: 'application/json' },
    );
    Object.defineProperty(fileInput.element, 'files', { value: [file], configurable: true });
    await fileInput.trigger('change');
    await wrapper.vm.$nextTick();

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
    const fileInput = wrapper.find('input[type="file"]');
    const file = new File(
      [JSON.stringify({ format_version: 1, encrypted: true, cipher: 'aes-256-gcm', nonce: 'AAAAAAAAAAAAAAAA', ciphertext: 'abc' })],
      'waggle-encrypted.json',
      { type: 'application/json' },
    );
    Object.defineProperty(fileInput.element, 'files', { value: [file], configurable: true });
    await fileInput.trigger('change');
    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();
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
    const fileInput = wrapper.find('input[type="file"]');
    const file = new File(
      [JSON.stringify({ format_version: 1, encrypted: false, exported_at: 'x', data: { cards: [], settings: {} } })],
      'f.json',
    );
    Object.defineProperty(fileInput.element, 'files', { value: [file], configurable: true });
    await fileInput.trigger('change');
    await wrapper.vm.$nextTick();

    const startBtn = wrapper.find('nldd-button[appearance="primary"]');
    await startBtn.trigger('click');

    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();

    expect(wrapper.text()).toContain('47 kaarten worden toegevoegd');
    expect(wrapper.text()).toContain('3 bestaan al');
    // Setting-keys worden gehumaniseerd: theme -> Thema, light -> Licht, dark -> Donker.
    expect(wrapper.text()).toContain('Thema');
    expect(wrapper.text()).toContain('Donker');

    // The row checkbox must be reachable by the name a user sees, not by the
    // raw settings key: aria-label overrides the neighbouring <label>.
    const rowCheckbox = wrapper.find('tbody input[type="checkbox"]');
    expect(rowCheckbox.attributes('aria-label')).toBe('Toepassen: Thema');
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
    const fileInput = wrapper.find('input[type="file"]');
    const file = new File(
      [JSON.stringify({ format_version: 1, encrypted: false, exported_at: 'x', data: { cards: [], settings: {} } })],
      'f.json',
    );
    Object.defineProperty(fileInput.element, 'files', { value: [file], configurable: true });
    await fileInput.trigger('change');
    await wrapper.vm.$nextTick();

    const group = wrapper.find('nldd-radio-button-group');
    group.element.dispatchEvent(
      new CustomEvent('change', { detail: { value: 'replace' }, bubbles: true }),
    );
    await wrapper.vm.$nextTick();

    const startBtn = wrapper.find('nldd-button[appearance="primary"]');
    await startBtn.trigger('click');

    await new Promise((r) => setTimeout(r, 0));
    await wrapper.vm.$nextTick();

    const alert = wrapper.find('[role="alert"]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toMatch(/12.*items/i);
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
    const fileInput = wrapper.find('input[type="file"]');
    const file = new File(
      [JSON.stringify({ format_version: 1, encrypted: false, exported_at: 'x', data: { cards: [], settings: {} } })],
      'f.json',
    );
    Object.defineProperty(fileInput.element, 'files', { value: [file], configurable: true });
    await fileInput.trigger('change');
    await wrapper.vm.$nextTick();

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

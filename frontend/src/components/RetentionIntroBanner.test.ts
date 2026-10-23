import { mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mutate = vi.fn();
const dismiss = vi.fn();
const settingsData = ref<Record<string, unknown> | null>(null);

vi.mock('../api/hooks', () => ({
  useSettings: () => ({ data: settingsData, isSuccess: computed(() => true) }),
  usePutSettings: () => ({ mutate, isPending: computed(() => false) }),
}));
vi.mock('../composables/useHint', () => ({
  useHint: () => ({ active: computed(() => true), dismiss }),
}));

import RetentionIntroBanner from './RetentionIntroBanner.vue';

const bothOff = {
  retention_finished_posts_days: null,
  retention_completed_cards_days: null,
  hints_seen: [],
};

describe('RetentionIntroBanner', () => {
  beforeEach(() => {
    mutate.mockReset();
    dismiss.mockReset();
  });

  it('toont niets als opruimen al aanstaat', () => {
    settingsData.value = {
      retention_finished_posts_days: 90,
      retention_completed_cards_days: 90,
      hints_seen: [],
    };

    const wrapper = mount(RetentionIntroBanner);

    expect(wrapper.find('[data-test="retention-intro"]').exists()).toBe(false);
  });

  it('toont niets als een van beide termijnen al is ingesteld', () => {
    settingsData.value = {
      retention_finished_posts_days: 90,
      retention_completed_cards_days: null,
      hints_seen: [],
    };

    const wrapper = mount(RetentionIntroBanner);

    expect(wrapper.find('[data-test="retention-intro"]').exists()).toBe(false);
  });

  it('brengt opruimen als nieuwe mogelijkheid, met het Mattermost-argument', () => {
    settingsData.value = { ...bothOff };

    const wrapper = mount(RetentionIntroBanner);

    const banner = wrapper.get('[data-test="retention-intro"]');
    expect(banner.attributes('text')).toBe('Nieuw: Waggle kan zelf opruimen');
    const supporting = banner.attributes('supporting-text');
    expect(supporting).toContain('Je berichten staan al in Mattermost');
    expect(supporting).toContain('opslag en energie');
    expect(supporting).toContain(
      'Stel daarom in dat Waggle je berichten automatisch opruimt',
    );
    expect(supporting).toContain(
      'Concepten en notities blijven trouwens altijd staan',
    );
  });

  it('biedt inschakelen als primaire actie en sluiten als secundaire', () => {
    settingsData.value = { ...bothOff };

    const wrapper = mount(RetentionIntroBanner);

    const enable = wrapper.get('[data-test="retention-enable"]');
    expect(enable.attributes('text')).toBe('Ruim berichten op na 90 dagen');
    expect(enable.attributes('appearance')).toBe('primary');
    const dismissBtn = wrapper.get('[data-test="retention-dismiss"]');
    expect(dismissBtn.attributes('text')).toBe('Sluit dit bericht');
    expect(dismissBtn.attributes('appearance')).toBe('secondary');
  });

  it('zet beide termijnen op 90 en sluit zichzelf na succes', async () => {
    settingsData.value = { ...bothOff };
    mutate.mockImplementation((_vars, opts) => opts?.onSuccess?.());

    const wrapper = mount(RetentionIntroBanner);
    await wrapper.get('[data-test="retention-enable"]').trigger('click');

    expect(mutate).toHaveBeenCalledWith(
      {
        retention_finished_posts_days: 90,
        retention_completed_cards_days: 90,
      },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
    expect(dismiss).toHaveBeenCalled();
  });

  it('sluit zichzelf niet als het opslaan mislukt', async () => {
    settingsData.value = { ...bothOff };
    mutate.mockImplementation((_vars, opts) => opts?.onError?.(new Error('boom')));

    const wrapper = mount(RetentionIntroBanner);
    await wrapper.get('[data-test="retention-enable"]').trigger('click');

    expect(mutate).toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
  });

  it('sluit via de sluitknop zonder termijnen op te slaan', async () => {
    settingsData.value = { ...bothOff };

    const wrapper = mount(RetentionIntroBanner);
    await wrapper.get('[data-test="retention-dismiss"]').trigger('click');

    expect(dismiss).toHaveBeenCalled();
    expect(mutate).not.toHaveBeenCalled();
  });
});

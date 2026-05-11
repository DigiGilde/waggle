import { describe, it, expect } from 'vitest';
import { useNlddBinding } from './useNlddBinding';

describe('useNlddBinding', () => {
  it('updates value from CustomEvent.detail.value', () => {
    const { value, onEvent } = useNlddBinding<string>('');
    const event = new CustomEvent('change', { detail: { value: 'hello' } });
    onEvent(event);
    expect(value.value).toBe('hello');
  });

  it('falls back to target.value when detail is absent', () => {
    const { value, onEvent } = useNlddBinding<string>('');
    const input = document.createElement('input');
    input.value = 'native-value';
    const event = new Event('change');
    Object.defineProperty(event, 'target', { value: input });
    onEvent(event);
    expect(value.value).toBe('native-value');
  });

  it('keeps current value when neither source provides a value', () => {
    const { value, onEvent } = useNlddBinding<string>('original');
    // Plain Event with no detail and no target value
    const event = new Event('change');
    onEvent(event);
    expect(value.value).toBe('original');
  });
});

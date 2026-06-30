import { describe, expect, it } from 'vitest';

import {
  atTime,
  bubblePresets,
  formatTimeUntil,
  nextWeekday,
  schedulePresets,
  toLocalDatetimeInput,
} from './scheduledTime';

describe('atTime', () => {
  it('sets hours and minutes, zeroes seconds and ms', () => {
    const d = new Date(2026, 3, 15, 9, 30, 45, 123); // 15 apr 2026 09:30:45.123
    const result = atTime(d, 14, 5);
    expect(result.getFullYear()).toBe(2026);
    expect(result.getMonth()).toBe(3);
    expect(result.getDate()).toBe(15);
    expect(result.getHours()).toBe(14);
    expect(result.getMinutes()).toBe(5);
    expect(result.getSeconds()).toBe(0);
    expect(result.getMilliseconds()).toBe(0);
  });

  it('does not mutate the input', () => {
    const d = new Date(2026, 3, 15, 9, 30);
    const before = d.getTime();
    atTime(d, 14, 5);
    expect(d.getTime()).toBe(before);
  });
});

describe('nextWeekday', () => {
  it('returns next Monday at 09:00 from a Sunday', () => {
    const sunday = new Date(2026, 3, 19, 12, 0); // 19 apr 2026 = Sunday
    const r = nextWeekday(1, 9, 0, sunday);
    expect(r.getDay()).toBe(1);
    expect(r.getHours()).toBe(9);
    // Should be the day after.
    expect(r.getDate()).toBe(20);
  });

  it('skips ahead 7 days when today matches and time has passed', () => {
    const monday1pm = new Date(2026, 3, 20, 13, 0); // Monday afternoon
    const r = nextWeekday(1, 9, 0, monday1pm); // Monday 09:00 already passed
    expect(r.getDay()).toBe(1);
    expect(r.getDate()).toBe(27);
  });

  it('uses today when day matches and time is still in the future', () => {
    const monday7am = new Date(2026, 3, 20, 7, 0);
    const r = nextWeekday(1, 9, 0, monday7am);
    expect(r.getDay()).toBe(1);
    expect(r.getDate()).toBe(20);
    expect(r.getHours()).toBe(9);
  });
});

describe('toLocalDatetimeInput', () => {
  it('formats yyyy-mm-ddThh:mm', () => {
    const d = new Date(2026, 3, 5, 9, 7);
    expect(toLocalDatetimeInput(d)).toBe('2026-04-05T09:07');
  });
});

describe('formatTimeUntil', () => {
  const NOW = new Date('2026-04-25T09:00:00');

  it('returns "nu" for past times', () => {
    expect(formatTimeUntil('2026-04-25T08:00:00', NOW)).toBe('nu');
  });

  it('returns minutes for sub-hour offsets', () => {
    expect(formatTimeUntil('2026-04-25T09:23:00', NOW)).toBe('over 23m');
  });

  it('returns hours-and-minutes for sub-day offsets', () => {
    expect(formatTimeUntil('2026-04-25T13:30:00', NOW)).toBe('over 4u 30m');
  });

  it('returns "morgen HH:mm" for ~24h offsets', () => {
    const result = formatTimeUntil('2026-04-26T09:00:00', NOW);
    expect(result).toMatch(/morgen/);
  });

  it('returns "over Nd" for week-or-less offsets', () => {
    expect(formatTimeUntil('2026-04-29T09:00:00', NOW)).toBe('over 4d');
  });
});

describe('bubblePresets', () => {
  it('always includes a tomorrow preset', () => {
    const presets = bubblePresets(new Date(2026, 3, 25, 14, 0));
    expect(presets.find((p) => p.key === 'tomorrow')).toBeTruthy();
  });

  it('skips end-of-day when 18:00 has already passed', () => {
    const after18 = new Date(2026, 3, 25, 19, 0);
    const presets = bubblePresets(after18);
    expect(presets.find((p) => p.key === 'eod')).toBeUndefined();
  });

  it('always includes the "Verras me" sentinel preset', () => {
    const presets = bubblePresets(new Date(2026, 3, 25, 14, 0));
    expect(presets.find((p) => p.key === 'someday')).toBeTruthy();
  });
});

describe('schedulePresets', () => {
  it('always includes a Morgen 08:00 preset', () => {
    const presets = schedulePresets(new Date(2026, 3, 25, 14, 0));
    const tomorrowAm = presets.find((p) => p.key === 'tomorrow-am');
    expect(tomorrowAm).toBeTruthy();
    expect(tomorrowAm!.label).toContain('08:00');
  });

  it('does not include an evening preset (work-hours focus)', () => {
    const presets = schedulePresets(new Date(2026, 3, 25, 14, 0));
    expect(presets.find((p) => p.key === 'tonight')).toBeUndefined();
  });

  it('does not duplicate Maandag 08:00 when tomorrow IS monday', () => {
    // Sun 26 apr 2026 -> tomorrow = Mon 27 apr -> "Morgen 08:00" already
    // covers Monday.
    const sunday = new Date(2026, 3, 26, 14, 0);
    const presets = schedulePresets(sunday);
    expect(presets.find((p) => p.key === 'tomorrow-am')).toBeTruthy();
    expect(presets.find((p) => p.key === 'monday')).toBeUndefined();
  });

  it('offers Vandaag 08:00 first when it is still before 08:00', () => {
    const presets = schedulePresets(new Date(2026, 3, 25, 7, 0));
    expect(presets[0]?.key).toBe('today-am');
    expect(presets[0]?.label).toBe('Vandaag 08:00');
    expect(new Date(presets[0]!.iso).getHours()).toBe(8);
  });

  it('omits Vandaag 08:00 once 08:00 has passed', () => {
    expect(schedulePresets(new Date(2026, 3, 25, 8, 0)).find((p) => p.key === 'today-am')).toBeUndefined();
    expect(schedulePresets(new Date(2026, 3, 25, 14, 0)).find((p) => p.key === 'today-am')).toBeUndefined();
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  atTime,
  bubblePresets,
  formatScheduleLabel,
  formatTimeUntil,
  nextWeekday,
  scheduleLine,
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

// Every quarter hour of four weeks, in three time zones: the weeks hold the
// daylight-saving switches of Amsterdam (29 Mar, 25 Oct) and Auckland
// (5 Apr, 27 Sep).
describe.each([
  { tz: 'UTC', julyNoonUtcHour: 12 },
  { tz: 'Europe/Amsterdam', julyNoonUtcHour: 14 },
  { tz: 'Pacific/Auckland', julyNoonUtcHour: 0 },
])('schedulePresets over whole weeks in $tz', ({ tz, julyNoonUtcHour }) => {
  const originalTz = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = tz;
  });
  afterAll(() => {
    process.env.TZ = originalTz;
  });

  it('runs in that time zone', () => {
    expect(new Date(Date.UTC(2026, 6, 1, 12)).getHours()).toBe(julyNoonUtcHour);
  });

  it('offers only future 08:00 moments, each once, in order', () => {
    const weekStarts = [Date.UTC(2026, 2, 23), Date.UTC(2026, 2, 30), Date.UTC(2026, 8, 21), Date.UTC(2026, 9, 19)];
    for (const start of weekStarts) {
      for (let t = start; t < start + 7 * 24 * 3600_000; t += 15 * 60_000) {
        const now = new Date(t);
        const presets = schedulePresets(now);
        const times = presets.map((p) => new Date(p.iso));
        const at = `${tz} ${now.toString()}`;

        for (const time of times) {
          expect(time.getTime(), at).toBeGreaterThan(now.getTime());
          expect([time.getHours(), time.getMinutes()], at).toEqual([8, 0]);
        }
        const ms = times.map((time) => time.getTime());
        expect(ms, at).toEqual([...new Set(ms)].sort((a, b) => a - b));

        const keys = presets.map((p) => p.key);
        expect(keys.includes('today-am'), at).toBe(now.getHours() < 8);
        expect(keys, at).toContain('tomorrow-am');
        const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
        expect(times[keys.indexOf('tomorrow-am')].toDateString(), at).toBe(tomorrow.toDateString());
        const monday = keys.indexOf('monday');
        if (monday >= 0) expect(times[monday].getDay(), at).toBe(1);
        else expect(tomorrow.getDay() === 1 || now.getDay() === 1, at).toBe(true);
      }
    }
  });
});

describe('scheduleLine', () => {
  const inTwoHours = () => new Date(Date.now() + 2 * 3_600_000 + 30_000).toISOString();

  it('adds the time left while the message waits', () => {
    const scheduled_at = inTwoHours();
    expect(scheduleLine({ state: 'scheduled', scheduled_at })).toBe(
      `${formatScheduleLabel(scheduled_at)}, over 2u`,
    );
  });

  it('gives only the time once it no longer waits', () => {
    const scheduled_at = inTwoHours();
    expect(scheduleLine({ state: 'sending', scheduled_at })).toBe(formatScheduleLabel(scheduled_at));
  });

  it('is empty without a time', () => {
    expect(scheduleLine({ state: 'sent', scheduled_at: null })).toBe('');
  });
});

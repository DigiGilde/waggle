import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatEnd, formatPeriod, fromPeriodFields, periodPresets, toPeriodFields } from './statusTime';

const at = (y: number, m: number, d: number, h = 0, min = 0, s = 0) =>
  new Date(y, m - 1, d, h, min, s).toISOString();
const now = new Date(2026, 11, 24, 12);
const fields = (over = {}) => ({ startDate: '2026-12-24', endDate: '', startTime: '', endTime: '', ...over });

describe('fromPeriodFields', () => {
  it('counts the last day in', () => {
    expect(fromPeriodFields(fields({ startDate: '2026-12-25', endDate: '2027-01-03' }), now)).toEqual({
      startsAt: at(2026, 12, 25), endsAt: at(2027, 1, 4),
    });
  });

  it('is now for today, an empty start and a time that has passed', () => {
    for (const over of [{}, { startDate: '' }, { startTime: '11:00' }]) {
      expect(fromPeriodFields(fields(over), now)).toEqual({ startsAt: null, endsAt: null });
    }
  });

  it('takes a time at either end', () => {
    expect(fromPeriodFields(fields({ startTime: '17:00', endDate: '2027-01-03' }), now)).toEqual({
      startsAt: at(2026, 12, 24, 17), endsAt: at(2027, 1, 4),
    });
    expect(fromPeriodFields(fields({ endDate: '2027-01-03', endTime: '08:30' }), now).endsAt).toBe(
      at(2027, 1, 3, 8, 30),
    );
  });
});

describe('on a day the clock changes', () => {
  const originalTZ = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = 'Europe/Amsterdam';
  });
  afterAll(() => {
    if (originalTZ === undefined) delete process.env.TZ;
    else process.env.TZ = originalTZ;
  });

  it.each([
    ['2027-03-28', 23],
    ['2027-10-31', 25],
  ])('%s runs from midnight to midnight, %i hours', (date, hours) => {
    const { startsAt, endsAt } = fromPeriodFields(fields({ startDate: date, endDate: date }), now);
    expect(new Date(startsAt!).getHours()).toBe(0);
    expect(Date.parse(endsAt!) - Date.parse(startsAt!)).toBe(hours * 3_600_000);
  });
});

describe('toPeriodFields', () => {
  it.each([
    fields({ startDate: '2026-12-25', endDate: '2027-01-03' }),
    fields({ startDate: '2026-12-25' }),
    fields({ startDate: '2026-12-25', startTime: '17:00', endDate: '2027-01-03', endTime: '08:30' }),
  ])('reads back what was sent: %o', (f) => {
    const { startsAt, endsAt } = fromPeriodFields(f, now);
    expect(toPeriodFields(startsAt, endsAt, now)).toEqual(f);
  });

  it('starts today when the start is now', () => {
    expect(toPeriodFields(null, null, now)).toEqual(fields());
  });

  it("reads Mattermost's own end of the day as a whole day", () => {
    expect(toPeriodFields(null, at(2026, 12, 24, 23, 59, 59), now)).toEqual(fields({ endDate: '2026-12-24' }));
  });
});

describe('periodPresets', () => {
  it.each([
    ['a Thursday', now, '2026-12-28', '2027-01-03'],
    ['a Monday', new Date(2026, 11, 21), '2026-12-28', '2027-01-03'],
    ['a Sunday', new Date(2026, 11, 27), '2026-12-28', '2027-01-03'],
  ])('puts next week after %s', (_, day, startDate, endDate) => {
    expect(periodPresets(day)[2]).toEqual({ label: 'Volgende week', startDate, endDate });
  });

  it('has single days', () => {
    expect(periodPresets(now).slice(0, 2)).toEqual([
      { label: 'Vandaag', startDate: '2026-12-24', endDate: '2026-12-24' },
      { label: 'Morgen', startDate: '2026-12-25', endDate: '2026-12-25' },
    ]);
  });
});

describe('formatPeriod', () => {
  it.each([
    [at(2026, 12, 25), at(2027, 1, 4), 'Van morgen tot en met zo 3 jan 2027'],
    [at(2026, 12, 28), at(2026, 12, 29), 'Ma 28 dec, de hele dag'],
    [at(2026, 12, 25), at(2026, 12, 26), 'Morgen, de hele dag'],
    [at(2026, 12, 24, 17), at(2026, 12, 29), 'Van vandaag 17:00 tot en met ma 28 dec'],
    [at(2026, 12, 28), at(2026, 12, 28, 17), 'Van ma 28 dec tot ma 28 dec 17:00'],
    [at(2026, 12, 28), null, 'Vanaf ma 28 dec, geen einde'],
  ])('%s to %s', (start, end, text) => {
    expect(formatPeriod(start, end, now)).toBe(text);
  });

  it('says only the end of what runs already', () => {
    expect(formatEnd(at(2026, 12, 25), now)).toBe('Tot en met vandaag');
    expect(formatEnd(at(2026, 12, 25, 9), now)).toBe('Tot morgen 09:00');
    expect(formatEnd(null, now)).toBe('Geen einde');
  });
});

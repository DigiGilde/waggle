/** The period of a status: whole days, or with a time at either end. */

/** What the period fields hold. Dates are `yyyy-mm-dd`, times `HH:mm`, '' is empty. */
export interface PeriodFields {
  startDate: string;
  /** The last day the status shows. Empty: no end. */
  endDate: string;
  /** Empty: from the start of the first day. */
  startTime: string;
  /** Empty: until the last day is over. */
  endTime: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function toDateField(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function toTimeField(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function shiftDays(d: Date, days: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
}

export function tomorrow(): string {
  return shiftDays(new Date(), 1).toISOString();
}

/** The last whole day when `end` closes one, else null. Mattermost's own "today"
 * ends a second before midnight. */
function lastWholeDay(end: Date): Date | null {
  const time = toTimeField(end);
  if (time === '00:00') return shiftDays(end, -1);
  return time === '23:59' ? shiftDays(end, 0) : null;
}

/** A start of null is now. */
export function toPeriodFields(
  startsAt: string | null,
  endsAt: string | null,
  now: Date = new Date(),
): PeriodFields {
  const start = startsAt ? new Date(startsAt) : null;
  const startTime = start ? toTimeField(start) : '';
  const end = endsAt ? new Date(endsAt) : null;
  const wholeDay = end && lastWholeDay(end);
  return {
    startDate: toDateField(start ?? now),
    startTime: startTime === '00:00' ? '' : startTime,
    endDate: end ? toDateField(wholeDay ?? end) : '',
    endTime: end && !wholeDay ? toTimeField(end) : '',
  };
}

/** Local time, so a day that is an hour shorter or longer stays a whole day. */
function localMoment(date: string, time: string, addDays = 0): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hours, minutes] = time ? time.split(':').map(Number) : [0, 0];
  return new Date(y, m - 1, d + addDays, hours, minutes);
}

/** The moments to send; a start that has passed is null, for now. */
export function fromPeriodFields(
  fields: PeriodFields,
  now: Date = new Date(),
): { startsAt: string | null; endsAt: string | null } {
  const start = localMoment(fields.startDate || toDateField(now), fields.startTime);
  const end = fields.endDate
    ? localMoment(fields.endDate, fields.endTime, fields.endTime ? 0 : 1)
    : null;
  return {
    startsAt: start > now ? start.toISOString() : null,
    endsAt: end?.toISOString() ?? null,
  };
}

export interface PeriodPreset {
  label: string;
  startDate: string;
  endDate: string;
}

/** Periods to pick in one click. A week runs from Monday to Sunday. */
export function periodPresets(now: Date = new Date()): PeriodPreset[] {
  const monday = 7 - ((now.getDay() + 6) % 7);
  const preset = (label: string, from: number, to = from) => ({
    label,
    startDate: toDateField(shiftDays(now, from)),
    endDate: toDateField(shiftDays(now, to)),
  });
  return [
    preset('Vandaag', 0),
    preset('Morgen', 1),
    preset('Volgende week', monday, monday + 6),
  ];
}

/** "vandaag", "ma 4 jan", with the year once it is another one. */
function formatDay(d: Date, now: Date): string {
  const date = toDateField(d);
  if (date === toDateField(now)) return 'vandaag';
  if (date === toDateField(shiftDays(now, 1))) return 'morgen';
  return d.toLocaleDateString('nl-NL', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

function formatStart(d: Date, now: Date): string {
  const time = toTimeField(d);
  return time === '00:00' ? formatDay(d, now) : `${formatDay(d, now)} ${time}`;
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "tot en met zo 3 jan", or "tot zo 3 jan 17:00" for an end during the day. */
function endText(end: Date, now: Date): string {
  const wholeDay = lastWholeDay(end);
  return wholeDay
    ? `tot en met ${formatDay(wholeDay, now)}`
    : `tot ${formatDay(end, now)} ${toTimeField(end)}`;
}

export function formatEnd(endsAt: string | null, now: Date = new Date()): string {
  return endsAt ? capitalise(endText(new Date(endsAt), now)) : 'Geen einde';
}

export function formatPeriod(
  startsAt: string,
  endsAt: string | null,
  now: Date = new Date(),
): string {
  const start = new Date(startsAt);
  if (!endsAt) return `Vanaf ${formatStart(start, now)}, geen einde`;
  const end = new Date(endsAt);
  const wholeDay = lastWholeDay(end);
  if (wholeDay && toTimeField(start) === '00:00' && toDateField(start) === toDateField(wholeDay)) {
    return `${capitalise(formatDay(start, now))}, de hele dag`;
  }
  return `Van ${formatStart(start, now)} ${endText(end, now)}`;
}

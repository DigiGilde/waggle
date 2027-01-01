/**
 * Pure date / time helpers shared by BubbleMenuButton (snooze) and
 * SchedulePopover (scheduled-send). Extracted so both consumers compute
 * presets the same way and tests don't have to mock React.
 */
import type { ScheduledPost } from '../types/api';

/** Return a copy of `d` with hours/minutes set to (h, m), seconds 0. */
export function atTime(d: Date, h: number, m: number): Date {
  const copy = new Date(d);
  copy.setHours(h, m, 0, 0);
  return copy;
}

/**
 * Next occurrence of the given day-of-week (0=Sun..6=Sat) at h:m.
 * If today matches and the time has already passed, advance one week.
 */
export function nextWeekday(target: number, h: number, m: number, now: Date = new Date()): Date {
  const candidate = atTime(now, h, m);
  const todayDow = now.getDay();
  let deltaDays = (target - todayDow + 7) % 7;
  if (deltaDays === 0 && candidate.getTime() <= now.getTime()) {
    deltaDays = 7;
  }
  candidate.setDate(candidate.getDate() + deltaDays);
  return candidate;
}

/** Format a Date for the value attr of an `<input type="datetime-local">`. */
export function toLocalDatetimeInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Render an ISO-8601 timestamp as a human-readable Dutch date+time. */
export function formatScheduleLabel(iso: string): string {
  const d = new Date(iso);
  const datePart = d.toLocaleDateString('nl-NL', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
  const timePart = d.toLocaleTimeString('nl-NL', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${datePart} ${timePart}`;
}

/**
 * "over 4u 13m" / "morgen 09:00". Used in QueuedRow to show how soon a
 * scheduled post fires.
 */
export function formatTimeUntil(iso: string, now: Date = new Date()): string {
  const target = new Date(iso);
  const diffMs = target.getTime() - now.getTime();
  if (diffMs <= 0) return 'nu';
  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 60) return `over ${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours < 24) return minutes > 0 ? `over ${hours}u ${minutes}m` : `over ${hours}u`;
  const days = Math.floor(hours / 24);
  if (days === 1) return `morgen ${target.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })}`;
  if (days < 7) return `over ${days}d`;
  return formatScheduleLabel(iso);
}

/** When a message goes or went out, with how long that still takes while it waits. */
export function scheduleLine(post: Pick<ScheduledPost, 'scheduled_at' | 'state'>): string {
  if (!post.scheduled_at) return '';
  const time = formatScheduleLabel(post.scheduled_at);
  return post.state === 'scheduled' ? `${time}, ${formatTimeUntil(post.scheduled_at)}` : time;
}

/** Local `yyyy-mm-dd` and `hh:mm`, as the date and time fields hold them. */
export interface CustomMoment {
  date: string;
  time: string;
}

export interface TimePreset {
  key: string;
  label: string;
  iso: string;
}

/** Snooze / bubble-up preset set: end-of-day, tomorrow morning, weekday-relative. */
export function bubblePresets(now: Date = new Date()): TimePreset[] {
  const presets: TimePreset[] = [];

  // End of day (18:00 today) - only if not yet passed.
  const endOfDay = atTime(now, 18, 0);
  if (endOfDay.getTime() > now.getTime()) {
    presets.push({ key: 'eod', label: 'Einde dag (18:00)', iso: endOfDay.toISOString() });
  }

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(6, 0, 0, 0);
  presets.push({ key: 'tomorrow', label: 'Morgenochtend (06:00)', iso: tomorrow.toISOString() });

  const friMorning = nextWeekday(5, 6, 0, now);
  if (friMorning.toDateString() !== tomorrow.toDateString()) {
    presets.push({ key: 'fri-am', label: 'Vrijdag (06:00)', iso: friMorning.toISOString() });
  }

  const friEvening = nextWeekday(5, 18, 0, now);
  if (friEvening.getTime() !== endOfDay.getTime()) {
    presets.push({ key: 'fri-pm', label: 'Vrijdag (18:00)', iso: friEvening.toISOString() });
  }

  const monMorning = nextWeekday(1, 6, 0, now);
  if (monMorning.toDateString() !== tomorrow.toDateString()) {
    presets.push({
      key: 'next-mon',
      label: 'Volgende week maandag (06:00)',
      iso: monMorning.toISOString(),
    });
  }

  // Surprise me: random day 7-180 ahead, random time 06:00-22:00.
  const daysAhead = 7 + Math.floor(Math.random() * (180 - 7 + 1));
  const hour = 6 + Math.floor(Math.random() * (22 - 6 + 1));
  const minute = Math.floor(Math.random() * 60);
  const someday = new Date(now);
  someday.setDate(someday.getDate() + daysAhead);
  someday.setHours(hour, minute, 0, 0);
  presets.push({ key: 'someday', label: 'Verras me', iso: someday.toISOString() });

  return presets;
}

/**
 * Scheduled-send preset set. Work-hours only - no evening option, since
 * scheduled-send is meant to keep collaborators free of off-hours pings.
 */
export function schedulePresets(now: Date = new Date()): TimePreset[] {
  const presets: TimePreset[] = [];

  // Vandaag 08:00 - only while it is still in the future (i.e. before 08:00),
  // so an early-morning composer can still aim for the start of the workday.
  const todayAm = atTime(now, 8, 0);
  if (todayAm.getTime() > now.getTime()) {
    presets.push({ key: 'today-am', label: 'Vandaag 08:00', iso: todayAm.toISOString() });
  }

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 0, 0, 0);
  presets.push({ key: 'tomorrow-am', label: 'Morgen 08:00', iso: tomorrow.toISOString() });

  // Monday 08:00 - skip if it overlaps "morgen 08:00" (tomorrow == Monday) or,
  // on a Monday before 08:00, "vandaag 08:00".
  const monday = nextWeekday(1, 8, 0, now);
  if (monday.toDateString() !== tomorrow.toDateString() && monday.getTime() !== todayAm.getTime()) {
    presets.push({ key: 'monday', label: 'Maandag 08:00', iso: monday.toISOString() });
  }

  return presets;
}

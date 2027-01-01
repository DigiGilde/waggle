import { OVERVIEW_ICON, TRACK_ICON } from './cardIcons';

/** The pages in the bar at the bottom of a phone. */
export const MAIN_PLACES = [
  { text: 'Postvak', icon: OVERVIEW_ICON.postvak, route: 'postvak' },
  { text: 'Nog te doen', icon: TRACK_ICON.todo, route: 'nog-te-doen' },
];

export function isMainPlace(routeName: unknown): boolean {
  return MAIN_PLACES.some((place) => place.route === routeName);
}

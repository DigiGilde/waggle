/**
 * The server tab chosen on the Postvak, Meelezen and Kanalen pages, remembered
 * per browser and shared by all three. `null` is "Alle servers".
 */
const STORAGE_KEY = 'waggle:postvak-server-tab-v1';

export function loadServerTab(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function saveServerTab(accountId: string | null): void {
  try {
    if (accountId === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, accountId);
  } catch {
    /* storage unavailable - the choice lasts for this page only */
  }
}

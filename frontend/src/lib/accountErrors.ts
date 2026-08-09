/**
 * Maps a failed account save onto the field that caused it.
 *
 * The endpoint returns 422 for three unrelated causes: Pydantic validation
 * (token shape, and the SSRF guard on base_url), an invalid Mattermost token,
 * and - until the backend split - an unreachable server. The validation body
 * names the offending field in `loc`, which is the only way to tell the first
 * case apart from the second.
 */

export type AccountErrorField = 'token' | 'baseUrl' | null;

export interface AccountErrorTarget {
  /** null means: no field owns this, show it panel-level. */
  field: AccountErrorField;
  message: string;
}

function statusOf(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const status = (err as { status?: unknown }).status;
  return typeof status === 'number' ? status : undefined;
}

/** Field names from a FastAPI validation body: `{detail: [{loc: [...]}]}`. */
function validationFields(err: unknown): string[] {
  const body = (err as { body?: unknown } | null)?.body;
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (!Array.isArray(detail)) return [];
  return detail.flatMap((entry) => {
    const loc = (entry as { loc?: unknown })?.loc;
    return Array.isArray(loc) ? loc.map(String) : [];
  });
}

/**
 * Always returns a target. An error carrying no status - a network failure, an
 * abort, a thrown TypeError - is panel-level rather than nothing, so it cannot
 * fail silently.
 */
export function accountErrorTarget(err: unknown): AccountErrorTarget {
  switch (statusOf(err)) {
    case 409:
      return { field: 'baseUrl', message: 'Deze Mattermost-server is al gekoppeld.' };
    case 502:
      return {
        field: 'baseUrl',
        message: 'Kan deze server niet bereiken - controleer de basis-URL.',
      };
    case 400:
      return { field: null, message: 'Geef een nieuw token of label op om bij te werken.' };
    case 422:
      return validationFields(err).includes('base_url')
        ? {
            field: 'baseUrl',
            message:
              'Deze basis-URL is niet toegestaan. Gebruik de https-URL van je Mattermost-server.',
          }
        : { field: 'token', message: 'Token is ongeldig - controleer en probeer opnieuw' };
    default:
      return { field: null, message: 'Opslaan mislukt.' };
  }
}

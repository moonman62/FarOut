// Date arithmetic the physical sources share. Two parsers print `MM/DD/YYYY` and three modules need
// a millisecond constant; keeping both here stops the copies drifting apart.

export const DAY_MS = 86_400_000;

/** `12/11/2026` → `2026-12-11`, or null. A trailing time is ignored. */
export function usDate(value) {
  const match = /(\d{2})\/(\d{2})\/(\d{4})/.exec(String(value ?? ""));
  return match ? `${match[3]}-${match[1]}-${match[2]}` : null;
}

/** Whole days from one ISO date to another, positive when `to` is later. */
export function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

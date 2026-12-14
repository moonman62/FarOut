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

/**
 * A New York wall-clock time on a day, as an ISO UTC instant. The offset is read from the zone itself,
 * so a summer publication is not stamped an hour late.
 */
export function nyToUtc(day, time) {
  const probe = new Date(`${day}T${time}:00Z`);
  const offset = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "shortOffset" })
    .formatToParts(probe).find((part) => part.type === "timeZoneName")?.value ?? "GMT-5";
  const match = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(offset);
  const sign = match?.[1] === "-" ? -1 : 1;
  const minutes = match ? sign * (Number(match[2]) * 60 + Number(match[3] ?? 0)) : -300;
  return new Date(probe.getTime() - minutes * 60_000).toISOString();
}

// The member list: the official House MemberData.xml, kept as rows with committee assignments so
// identity and discovery can read the current universe. Refreshing is at most once a day; a failed
// refresh reuses the stored list, and only an empty list with no stored members is fatal.

import { MEMBERS_STALE_HOURS } from "./config.js";
import { transaction } from "./db.js";
import { parseMemberData } from "./house.js";
import { getMetaValue, memberRows, replaceMembers, setMetaValue } from "./repo.js";

const REFRESHED_KEY = "members_refreshed_at";
const STALE_MS = MEMBERS_STALE_HOURS * 60 * 60 * 1000;

/**
 * Fetch and replace the member list. The timestamp only moves on success, so a transient failure
 * retries on the next run instead of looking fresh.
 *
 * @returns {Promise<number>} the number of members stored
 */
export async function refreshMembers(db, transport, at) {
  if (typeof transport?.memberData !== "function") {
    throw new Error("The member list needs a transport with memberData().");
  }
  const members = parseMemberData(await transport.memberData());
  transaction(db, () => replaceMembers(db, members, { at }));
  setMetaValue(db, REFRESHED_KEY, at);
  return members.length;
}

/**
 * The stored member list, refreshed first when it is empty or older than the snapshots are good
 * for. A failed refresh falls back to the stored list; no list at all throws, so discovery fails
 * closed instead of dropping every candidate for a day.
 */
export async function ensureMembers(db, transport, now) {
  const stored = memberRows(db);
  const refreshed = getMetaValue(db, REFRESHED_KEY);
  const fresh = stored.length && refreshed && now.getTime() - Date.parse(refreshed) < STALE_MS;
  if (fresh) return stored;

  try {
    await refreshMembers(db, transport, now.toISOString());
  } catch (err) {
    if (stored.length) return stored;
    throw new Error(`The member list is empty and its refresh failed: ${err.message}`);
  }
  return memberRows(db);
}

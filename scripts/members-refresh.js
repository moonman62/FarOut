// Refresh the official House member list and its committee assignments now, outside the daily run.
//
//   pnpm members:refresh
//
// The same official MemberData.xml discovery reads once a day; a failed refresh leaves the stored
// list untouched. Contact must be set first (`pnpm contact`), as for every House request.

import { DB_PATH, MODE } from "../src/config.js";
import { requireContact } from "../src/contact.js";
import { openDb } from "../src/db.js";
import { createHouseTransport } from "../src/house.js";
import { refreshMembers } from "../src/members.js";

const db = openDb(DB_PATH, { mode: MODE });
try {
  requireContact();
  const at = new Date().toISOString();
  const count = await refreshMembers(db, createHouseTransport(), at);
  console.log(`Refreshed the official member list: ${count} members and their committees at ${at}.`);
} catch (err) {
  console.error("Member refresh failed:", err.message);
  process.exitCode = 1;
} finally {
  db.close();
}

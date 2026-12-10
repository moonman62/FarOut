// Ingest entry. Ticket 01 provides the mode-aware shell; later tickets add discovery,
// parsing, pricing and the ledger to runDaily behind this command.

import { DB_PATH, MODE } from "./config.js";
import { openDb } from "./db.js";

const db = openDb(DB_PATH, { mode: MODE });
db.close();

if (MODE === "live") {
  console.log("Live ingest foundation ready: the database and schema are in place.");
  console.log("The SEC/prices/ledger stages land in follow-up tickets; no filings were fetched.");
} else {
  console.log("Ingest ran against the demo database. Nothing was fetched.");
  console.log("Use the live desk: PowerShell: $env:FAROUT_MODE=\"live\"; pnpm ingest");
}

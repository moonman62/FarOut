import { openDb } from "../src/db.js";
const db = openDb(process.env.FAROUT_DB, { mode: "live" });
console.log("signals", db.prepare("SELECT ticker, kind, direction, strength, source, source_url, price_usd, value_usd, crowding FROM signals").all());
console.log("inbox", db.prepare("SELECT ticker, state, reject_reason FROM filings_inbox").all());
console.log("cohorts", db.prepare("SELECT ticker, horizon_days, state, aix FROM cohorts").all());
console.log("meta", db.prepare("SELECT key, value FROM meta WHERE key IN ('demo','as_of','methodology_version')").all());
db.close();

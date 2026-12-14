import { openDb } from "./src/db.js";
import { cotHistory } from "./src/repo.js";
import { percentile } from "./src/cohort.js";
const db = openDb("data/live.db", { mode: "live" });
const rows = cotHistory(db, "GC", "swap", { since: "2023-01-01", limit: 500 });
const shares = rows.map((r) => -(((r.long - r.short) / r.oi) * 100)).sort((a, b) => a - b);
console.log("n", shares.length, "min", shares[0].toFixed(1), "p90", percentile(shares, 0.9).toFixed(1), "max", shares.at(-1).toFixed(1));
const last = rows.at(-1);
console.log("last share", (-(((last.long - last.short) / last.oi) * 100)).toFixed(1), last.report_date);

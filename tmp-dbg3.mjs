import { openDb } from "./src/db.js";
const db = openDb("data/live.db", { mode: "live" });
console.log("signals", db.prepare("SELECT COUNT(*) n FROM signals WHERE lens='futures'").get().n);
console.log("distinct keys", db.prepare("SELECT COUNT(DISTINCT external_id) n FROM signals").get().n);
console.log(db.prepare("SELECT kind, COUNT(*) n, MIN(informed_at) a, MAX(informed_at) b FROM signals GROUP BY kind").all());
console.log("obs", db.prepare("SELECT COUNT(*) n FROM cot_observation").get().n, "oi", db.prepare("SELECT COUNT(*) n FROM metal_open_interest").get().n);

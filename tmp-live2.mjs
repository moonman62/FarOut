import { openDb } from "./src/db.js";
import { buildDossier } from "./src/dossier.js";
const db = openDb("data/live.db", { mode: "live" });
console.log(db.prepare("SELECT root, COUNT(*) n, MAX(d) d FROM metal_open_interest GROUP BY root").all().map((r) => `${r.root}:${r.n}:${r.d}`).join(" "));
console.log(db.prepare("SELECT root, category, COUNT(*) n FROM cot_observation GROUP BY root, category").all().map((r) => `${r.root}-${r.category}:${r.n}`).join(" "));
console.log(db.prepare("SELECT ticker, kind, ratio, strength FROM signals WHERE lens='futures'").all());
const d = buildDossier(db, "GCZ26");
console.log("cover", d.contract.cover_state, d.contract.cover_days, "oi", d.contract.open_interest);

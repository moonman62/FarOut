import { openDb } from "./src/db.js";
import { buildDossier } from "./src/dossier.js";
const db = openDb(process.env.FAROUT_DB ?? "data/live.db", { mode: "live" });
console.log(db.prepare("SELECT ticker, contract_first_notice_day, contract_open_interest FROM issuers WHERE subject_class='contract'").all());
console.log(db.prepare("SELECT ticker, d, registered, withdrawn FROM registered_stock ORDER BY ticker").all().slice(0, 5));
console.log(db.prepare("SELECT ticker, d, notices, stopped FROM delivery_notice ORDER BY ticker, d").all());
const d = buildDossier(db, "GCZ26");
console.log(d.contract.cover_state, d.contract.first_notice_day, d.signals.length, d.brief.unknowns.slice(0,3));

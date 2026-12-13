// Resolve one queued (unresolved) House filer onto an official bioguide identity. Every stored
// signal on the placeholder actor moves with it and the open queue rows close.
//
//   pnpm resolve --actor=unresolved:pappas:chris:nh01 --bioguide=P000001
//
// The actor id and the official bioguide id both come from the inbox queue.

import { DB_PATH, MODE } from "../src/config.js";
import { openDb } from "../src/db.js";
import { resolveActorToMember } from "../src/identity.js";
import { getActor, openIdentityQueueForActor } from "../src/repo.js";

const args = Object.fromEntries(process.argv.slice(2)
  .filter((arg) => arg.startsWith("--") && arg.includes("="))
  .map((arg) => {
    const index = arg.indexOf("=");
    return [arg.slice(2, index), arg.slice(index + 1)];
  }));
const positional = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const actor = args.actor ?? positional[0];
const bioguide = args.bioguide ?? positional[1];

if (!actor || !bioguide || process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log("Usage: pnpm resolve --actor=<unresolved actor id> --bioguide=<official bioguide id>");
  if (!process.argv.includes("--help") && !process.argv.includes("-h")) process.exitCode = 2;
} else {
  const db = openDb(DB_PATH, { mode: MODE });
  try {
    const open = openIdentityQueueForActor(db, actor);
    if (!open.length) {
      console.error(`Actor ${actor} has no open queue row.`);
      process.exitCode = 1;
    } else {
      const result = resolveActorToMember(db, {
        actorId: actor, bioguideId: bioguide, at: new Date().toISOString(),
        note: `Resolved manually to bioguide:${bioguide}.`
      });
      const resolved = getActor(db, result.actorId);
      console.log(`Resolved ${actor} to ${result.actorId} (${resolved.role}, ${resolved.chamber} ${resolved.state}-${resolved.district}).`);
      console.log(`${result.signals_reassigned} signal row(s) moved; ${result.queue_rows} queue row(s) closed.`);
    }
  } catch (err) {
    console.error("Resolve failed:", err.message);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}

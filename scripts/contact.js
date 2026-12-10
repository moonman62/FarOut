// The one command that writes the declared SEC contact.
//
//   pnpm contact                                   show the current setting
//   pnpm contact --email="you@example.com"         set it (the only place it lives)
//
// EDGAR answers a bare client with 403. The contact is a local file, not an account, and the
// ingest refuses to run until it is set. Nothing here touches the network.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CONTACT_FILE_PATH } from "../src/config.js";
import { CONTACT_HINT, normalizeContact, readContact, secUserAgent } from "../src/contact.js";

const args = process.argv.slice(2);

if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: pnpm contact [--email=you@example.com] [--file <path>]");
  console.log("One setting, read by every SEC request. The ingest refuses while it is unset.");
  process.exit(0);
}

const fileIndex = args.indexOf("--file");
const file = fileIndex >= 0 ? args[fileIndex + 1] : CONTACT_FILE_PATH;
if (fileIndex >= 0 && !file) {
  console.error("--file needs a path.");
  process.exit(2);
}

const emailArg = args.find((arg) => arg.startsWith("--email="))?.slice("--email=".length);

if (emailArg == null) {
  const contact = readContact({ file });
  if (!contact) {
    console.log(`SEC contact: unset (${file})`);
    console.log(CONTACT_HINT);
    process.exit(0);
  }
  console.log(`SEC contact: ${contact}`);
  console.log(`User-Agent: ${secUserAgent(contact)}`);
  console.log(`Stored in ${file}. Change it with: pnpm contact --email="..."`);
  process.exit(0);
}

const contact = normalizeContact(emailArg);
if (!contact) {
  console.error(`"${emailArg}" is not an address. EDGAR asks for a contact an admin can reach, e.g. you@example.com.`);
  process.exit(2);
}

mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, `${contact}\n`, "utf8");
console.log(`SEC contact set to ${contact} in ${file}.`);
console.log(`Every SEC request now declares: ${secUserAgent(contact)}`);

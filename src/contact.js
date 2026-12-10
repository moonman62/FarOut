// The declared SEC contact, in exactly one place: the file at `CONTACT_FILE_PATH`.
//
// EDGAR refuses a bare curl (403) and its FAQ asks for a declared contact. There is no account,
// so the contact is a local setting the operator writes once with `pnpm contact --email=...`.
// Modules never fall back to a placeholder: an unset contact refuses the run with the fix in the
// message, so a scheduled night cannot silently identify itself as `contact@example.com`.

import { existsSync, readFileSync } from "node:fs";
import { CONTACT_FILE_PATH } from "./config.js";

const ADDRESS = /^[^@\s<>"]{1,120}@[^@\s<>"]+\.[^@\s<>"]+$/;

export const CONTACT_HINT = 'Set the SEC contact once: pnpm contact --email="you@example.com"';

/** A contact string in canonical form, or `null` when it is not usable. */
export function normalizeContact(raw) {
  const value = String(raw ?? "").trim().replace(/^"(.*)"$/, "$1").trim();
  if (!value || value.length > 160 || /[\r\n]/.test(value)) return null;
  return ADDRESS.test(value) ? value : null;
}

/** The stored contact, or `null` when the file is absent or unusable. */
export function readContact({ file = CONTACT_FILE_PATH } = {}) {
  if (!existsSync(file)) return null;
  try {
    return normalizeContact(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** A failed contact check that carries a stable code for the CLI. */
export class ContactError extends Error {
  constructor(message) {
    super(message);
    this.name = "ContactError";
    this.code = "contact_unset";
  }
}

/**
 * The stored contact, or a refusal that names the one command which fixes it.
 * Both the ingest and the universe refresh call this before any network work.
 */
export function requireContact({ file = CONTACT_FILE_PATH } = {}) {
  const contact = readContact({ file });
  if (contact) return contact;
  throw new ContactError(
    `SEC contact is not set. EDGAR requires a declared contact User-Agent.\n` +
    `${CONTACT_HINT}\n` +
    `The one setting lives in ${file}.`
  );
}

/** The declared User-Agent shape around a contact. */
export function secUserAgent(contact) {
  return `FarOut/0.2 (personal desk; ${contact})`;
}

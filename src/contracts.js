// A futures contract is a subject but not an issuer. It is keyed by exchange root and delivery
// month — `GC Z26` — and stored as an issuer row with `subject_class = 'contract'`, so the dossier,
// alerts and scores work unchanged. The key is immutable at roll: December stays December when
// January becomes front, or a signal would silently move to another contract mid-flight.

/** CME month codes, one letter each, in calendar order. */
import { METALS } from "./metals.js";

export const MONTH_CODES = Object.freeze({
  F: 1, G: 2, H: 3, J: 4, K: 5, M: 6, N: 7, Q: 8, U: 9, V: 10, X: 11, Z: 12
});

/** The tracked roots. COMEX metals only; a new root is a spec decision, not a config edit. */
export const CONTRACT_ROOTS = Object.freeze({
  GC: "Gold",
  SI: "Silver",
  HG: "Copper"
});

const MONTH_NAMES = Object.freeze([
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
]);

const KEY = /^([A-Z]{2})([A-Z])(\d{2})$/;

export function isContractRoot(root) {
  return typeof root === "string" && root in CONTRACT_ROOTS;
}

/** `GC` + `Z26` → `GCZ26`. Throws on an untracked root or a malformed month. */
export function contractKey(root, month) {
  const symbol = String(root).toUpperCase();
  const delivery = String(month).toUpperCase();
  if (!isContractRoot(symbol)) throw new Error(`Untracked contract root "${root}".`);
  const parsed = /^([A-Z])(\d{2})$/.exec(delivery);
  if (!parsed || !(parsed[1] in MONTH_CODES)) throw new Error(`Malformed delivery month "${month}".`);
  return `${symbol}${delivery}`;
}

/** `GCZ26` → `{ root: "GC", month: "Z26", year: 2026, month_number: 12 }`, or null. */
export function parseContractKey(key) {
  const match = KEY.exec(String(key).toUpperCase());
  if (!match) return null;
  const [, root, code, year] = match;
  if (!isContractRoot(root) || !(code in MONTH_CODES)) return null;
  return { root, month: `${code}${year}`, year: 2000 + Number(year), month_number: MONTH_CODES[code] };
}

export function isContractKey(key) {
  return parseContractKey(key) !== null;
}

/** `GCZ26` → `Gold December 2026`. A stub's name, never a ticker's. */
export function contractName(key) {
  const parsed = parseContractKey(key);
  if (!parsed) return String(key).toUpperCase();
  return `${CONTRACT_ROOTS[parsed.root]} ${MONTH_NAMES[parsed.month_number - 1]} ${parsed.year}`;
}

/** `DECEMBER` → `Z`. The exchange prints month names; the key needs codes. */
export function codeForMonthName(name) {
  const index = MONTH_NAMES.findIndex((month) => month.toUpperCase() === String(name).toUpperCase());
  return index === -1 ? null : Object.keys(MONTH_CODES)[index];
}

/** The first calendar day of the delivery month, ISO. Approximate FND; the calendar overwrites it. */
export function deliveryMonthStart(key) {
  const parsed = parseContractKey(key);
  if (!parsed) return null;
  const month = String(parsed.month_number).padStart(2, "0");
  return `${parsed.year}-${month}-01`;
}

/**
 * The contract's first notice day: the business day before its delivery month opens, which is the
 * COMEX rule for the metals and keeps working when the archived calendar page is unavailable.
 * The exchange's own calendar supersedes it whenever one is read.
 */
export function firstNoticeDay(key, { previousTradingDay }) {
  const start = deliveryMonthStart(key);
  return start ? previousTradingDay(start) : null;
}

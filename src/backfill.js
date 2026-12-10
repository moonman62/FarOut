// Pure backfill selection over submissions history. No I/O, no clock of its own.
//
// A calibration backfill covers the twelve months before `now`, not the nightly seven-day window.
// EDGAR lists the newest filings in `filings.recent` and older ones in `filings.files[]` pages
// (fetched by name); pages are walked newest first and stop once a page predates the window floor.
// Only forms 4 and 4/A inside the window are selected, once per accession.

import { BACKFILL_MONTHS } from "./config.js";

const DAY_MS = 86_400_000;
const FORMS = new Set(["4", "4/A"]);

const str = (value) => String(value ?? "").trim();
const day = (value) => str(value).slice(0, 10);

/**
 * The window a backfill covers: `months` calendar months before `now`, up to `now`.
 *
 * @param {Date} now
 * @param {{months?: number}} [options]
 * @returns {{from: string, to: string}}
 */
export function backfillWindow(now, { months = BACKFILL_MONTHS } = {}) {
  const to = new Date(now);
  const from = new Date(to);
  from.setUTCMonth(from.getUTCMonth() - months);
  return { from: from.toISOString(), to: to.toISOString() };
}

/**
 * Normalise either submissions shape to row objects:
 * `filings.recent` is columnar, an additional page file is an array of objects.
 */
export function normaliseFilings(body) {
  const filings = body?.filings;
  const rows = Array.isArray(filings) ? filings
    : Array.isArray(filings?.recent) ? filings.recent
    : filings?.recent;
  if (Array.isArray(rows)) {
    return rows.map((row) => ({
      accession: str(row?.accessionNumber ?? row?.accession),
      form: str(row?.form ?? row?.formType),
      acceptedAt: str(row?.acceptanceDateTime ?? row?.acceptedAt),
      filedAt: day(row?.filingDate ?? row?.filedAt),
      reportDate: day(row?.reportDate ?? row?.report),
      primaryDocument: str(row?.primaryDocument) || null
    }));
  }
  if (!rows || !Array.isArray(rows.accessionNumber)) return [];
  return rows.accessionNumber.map((accession, index) => ({
    accession: str(accession),
    form: str(rows.form?.[index]),
    acceptedAt: str(rows.acceptanceDateTime?.[index]),
    filedAt: day(rows.filingDate?.[index]),
    reportDate: day(rows.reportDate?.[index]),
    primaryDocument: str(rows.primaryDocument?.[index]) || null
  }));
}

/**
 * The pages a window has to walk, newest first: the recent block, then history files whose range
 * reaches into the window. An old page ends the walk.
 *
 * @returns {Array<{kind:"recent"}|{kind:"page", name:string, filingFrom:string, filingTo:string}>}
 */
export function backfillPages(body, window) {
  const pages = [{ kind: "recent" }];
  const floor = day(window.from);
  const files = Array.isArray(body?.filings?.files) ? body.filings.files : [];
  const usable = files
    .map((file) => ({
      kind: "page",
      name: str(file?.name),
      filingFrom: day(file?.filingFrom),
      filingTo: day(file?.filingTo)
    }))
    .filter((file) => file.name && (!file.filingTo || file.filingTo >= floor))
    .sort((a, b) => b.filingTo.localeCompare(a.filingTo));
  return pages.concat(usable);
}

/**
 * Select the filings one page offers inside the window.
 *
 * @param {object|null} body A submissions body (recent block or history page).
 * @param {{window:{from:string,to:string}, seen?:Set<string>}} options `seen` is shared across the
 *        issuer's pages so an overlapping recent/page row is not fetched twice.
 * @returns {{selected: object[], skipped: {form:number, old:number, duplicate:number, undated:number}}}
 */
export function selectBackfillFilings(body, { window, seen = new Set() } = {}) {
  const skipped = { form: 0, old: 0, duplicate: 0, undated: 0 };
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);
  const selected = [];

  for (const row of normaliseFilings(body)) {
    if (!FORMS.has(row.form)) { skipped.form++; continue; }
    if (!row.accession) { skipped.undated++; continue; }
    const acceptedMs = Date.parse(row.acceptedAt);
    if (!Number.isFinite(acceptedMs)) { skipped.undated++; continue; }
    if (acceptedMs < from || acceptedMs > to) { skipped.old++; continue; }
    if (seen.has(row.accession)) { skipped.duplicate++; continue; }

    seen.add(row.accession);
    selected.push({
      accession: row.accession,
      form: row.form,
      acceptedAt: new Date(acceptedMs).toISOString(),
      filedAt: row.filedAt || null,
      reportDate: row.reportDate || row.filedAt || row.acceptedAt.slice(0, 10)
    });
  }
  return { selected, skipped };
}

/** Calendar days between two instants, at least one. */
export function daysBetween(fromIso, toIso) {
  const days = Math.ceil((Date.parse(toIso) - Date.parse(fromIso)) / DAY_MS);
  return Math.max(1, days);
}

// Pure discovery selection over one issuer's submissions JSON. No I/O, no clock of its own.
//
// ADR-0005 bounds a run by the per-issuer cursor: only forms 4 and 4/A accepted strictly after
// the cursor, and a seven-day floor heals downtime without turning a manual run into a backfill.
// Rows are ordered by acceptance so the cursor can advance monotonically as they are stored.

import { INGEST_CATCHUP_DAYS } from "./config.js";

const DAY_MS = 86_400_000;
const FORMS = new Set(["4", "4/A"]);

/**
 * Select the filings one issuer's submissions feed offers inside the window.
 *
 * @param {object|null} submissions The submissions JSON body.
 * @param {{cursor?: {last_acceptance_at?: string|null}|null, now: Date,
 *          catchupDays?: number}} options
 * @returns {{selected: object[], skipped: {form:number, old:number, duplicate:number, undated:number},
 *            floor: string}}
 */
export function selectNewFilings(submissions, { cursor = null, now, catchupDays = INGEST_CATCHUP_DAYS } = {}) {
  const skipped = { form: 0, old: 0, duplicate: 0, undated: 0 };
  const floorMs = Math.max(
    now.getTime() - catchupDays * DAY_MS,
    Date.parse(cursor?.last_acceptance_at ?? "") || 0
  );
  const floor = new Date(floorMs).toISOString();

  const recent = submissions?.filings?.recent;
  const accessions = recent?.accessionNumber;
  if (!Array.isArray(accessions)) return { selected: [], skipped, floor };

  const seen = new Set();
  const selected = [];
  for (let index = 0; index < accessions.length; index++) {
    const form = String(recent.form?.[index] ?? "").trim();
    if (!FORMS.has(form)) { skipped.form++; continue; }

    const accession = String(accessions[index] ?? "").trim();
    if (!accession) { skipped.undated++; continue; }
    if (seen.has(accession)) { skipped.duplicate++; continue; }

    const acceptedAt = String(recent.acceptanceDateTime?.[index] ?? "").trim();
    const acceptedMs = Date.parse(acceptedAt);
    if (!Number.isFinite(acceptedMs)) { skipped.undated++; continue; }
    if (acceptedMs <= floorMs) { skipped.old++; continue; }

    seen.add(accession);
    selected.push({
      accession,
      form,
      acceptedAt: new Date(acceptedMs).toISOString(),
      filedAt: String(recent.filingDate?.[index] ?? "").trim() || null,
      primaryDocument: String(recent.primaryDocument?.[index] ?? "").trim() || null
    });
  }

  selected.sort((a, b) => Date.parse(a.acceptedAt) - Date.parse(b.acceptedAt) || a.accession.localeCompare(b.accession));
  return { selected, skipped, floor };
}

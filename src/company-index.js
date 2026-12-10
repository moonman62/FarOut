// Pure parsers for EDGAR's daily company index and its JSON fallback. No I/O, no clock.
//
// `company.YYYYMMDD.idx` is fixed-width text; `index.YYYYMMDD.json` is the undocumented fallback.
// The index carries a filing date, never an acceptance time, so callers date a recovered filing to
// the end of that day. Both shapes are deduped on accession and bounded to the caller's universe.

const FORMS = new Set(["4", "4/A"]);
const padCik = (cik) => String(cik ?? "").replace(/\D/g, "").padStart(10, "0").slice(-10);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function accessionOf(file) {
  return String(file ?? "").match(/(\d{10}-\d{2}-\d{6})\.txt$/)?.[1] ?? null;
}

function shape({ cik, form, file, filed }) {
  const accession = accessionOf(file);
  if (!FORMS.has(form) || !accession || !DATE.test(filed)) return null;
  const digits = String(cik ?? "").trim();
  if (!digits) return null;
  return { cik: padCik(digits), form, accession, filedAt: filed };
}

/**
 * Parse the fixed-width company index. Columns: name 0–62, form 62–74, CIK 74–86, date 86–98,
 * file 98–. Header, separator and blank lines are ignored.
 */
export function parseCompanyIndex(text) {
  const rows = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (!line.trim() || /^Company Name/i.test(line) || /^-{5,}/.test(line)) continue;
    const row = shape({
      cik: line.slice(74, 86).trim(),
      form: line.slice(62, 74).trim(),
      filed: line.slice(86, 98).trim(),
      file: line.slice(98).trim()
    });
    if (row) rows.push(row);
  }
  return rows;
}

/** Parse the undocumented JSON index array; a missing or malformed body yields no rows. */
export function parseDailyIndexJson(body) {
  if (!Array.isArray(body)) return [];
  const rows = [];
  for (const item of body) {
    const row = shape({
      cik: item?.cik,
      form: String(item?.formType ?? item?.form ?? "").trim(),
      filed: String(item?.dateFiled ?? "").trim(),
      file: item?.fileName ?? item?.url
    });
    if (row) rows.push(row);
  }
  return rows;
}

/**
 * Keep only universe CIKs, forms 4/4A and accessions the caller has not already seen. Sorted by
 * accession so a run is deterministic; the first duplicate wins.
 */
export function selectIndexFilings(rows, { universeCiks = [], exclude = new Set() } = {}) {
  const universe = new Set([...universeCiks].map(padCik));
  const seen = new Set(exclude);
  const selected = [];
  for (const row of rows ?? []) {
    if (!universe.has(row.cik)) continue;
    if (seen.has(row.accession)) continue;
    seen.add(row.accession);
    selected.push(row);
  }
  return selected.sort((a, b) => a.accession.localeCompare(b.accession));
}

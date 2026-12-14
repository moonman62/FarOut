// The CFTC disaggregated futures-only report, as rows. One archive holds every market for every Tuesday
// of its year, so the parser is a filter: keep the three tracked market names exactly, and keep only the
// weeks newer than what is already stored.
//
// CSV is quote-aware because market names can carry commas. The header is mapped by name rather than by
// position, so a column inserted upstream does not silently shift every field.

import { COT_MARKETS } from "./config.js";

const REQUIRED = [
  "Market_and_Exchange_Names", "Report_Date_as_YYYY-MM-DD", "Open_Interest_All", "Contract_Units",
  "Prod_Merc_Positions_Long_All", "Prod_Merc_Positions_Short_All",
  "Swap_Positions_Long_All", "Swap__Positions_Short_All",
  "M_Money_Positions_Long_All", "M_Money_Positions_Short_All"
];

const CATEGORIES = {
  prod_merc: ["Prod_Merc_Positions_Long_All", "Prod_Merc_Positions_Short_All"],
  swap: ["Swap_Positions_Long_All", "Swap__Positions_Short_All"],
  m_money: ["M_Money_Positions_Long_All", "M_Money_Positions_Short_All"]
};

const rejection = (code, message) => ({ ok: false, rejection: { code, message } });
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** One CSV line to fields, honouring quotes and doubled quotes. */
export function splitCsv(line) {
  const fields = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') { field += '"'; index++; } else quoted = false;
      } else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { fields.push(field); field = ""; }
    else field += char;
  }
  fields.push(field);
  return fields;
}

const number = (value) => {
  const text = String(value ?? "").replace(/,/g, "").trim();
  if (!text) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * Parse archive text. `latestFor(root)` returns the newest stored report date for a root, so a re-parse
 * of the same archive writes nothing. Returns rows and the untracked market names that appeared.
 */
export function parseDisagg(text, { markets = COT_MARKETS, latestFor = () => null } = {}) {
  const lines = String(text ?? "").split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) return rejection("empty_archive", "The archive holds no rows.");

  const header = splitCsv(lines[0]).map((name) => name.trim());
  const at = Object.fromEntries(header.map((name, index) => [name, index]));
  const missing = REQUIRED.filter((name) => !(name in at));
  if (missing.length) return rejection("unexpected_header", `The archive header lacks ${missing.join(", ")}.`);

  const byName = new Map(Object.entries(markets).map(([root, name]) => [name.toUpperCase(), root]));
  const rows = [];
  const untracked = new Set();
  const skipped = { undated: 0, no_open_interest: 0, no_categories: 0 };

  for (const line of lines.slice(1)) {
    const fields = splitCsv(line);
    const name = String(fields[at.Market_and_Exchange_Names] ?? "").trim();
    const root = byName.get(name.toUpperCase());
    if (!root) { untracked.add(name); continue; }

    const reportDate = String(fields[at["Report_Date_as_YYYY-MM-DD"]] ?? "").trim();
    if (!ISO_DAY.test(reportDate)) { skipped.undated += 1; continue; }
    const latest = latestFor(root);
    if (latest && reportDate <= latest) continue;

    const oi = number(fields[at.Open_Interest_All]);
    if (!oi || oi <= 0) { skipped.no_open_interest += 1; continue; }

    const categories = {};
    for (const [category, [longKey, shortKey]] of Object.entries(CATEGORIES)) {
      const long = number(fields[at[longKey]]);
      const short = number(fields[at[shortKey]]);
      if (long == null || short == null) continue;
      categories[category] = { long, short };
    }
    if (!Object.keys(categories).length) { skipped.no_categories += 1; continue; }

    rows.push({ root, report_date: reportDate, units: String(fields[at.Contract_Units] ?? "").trim() || null, oi, categories });
  }

  return {
    ok: true,
    document: {
      rows: rows.sort((a, b) => a.report_date.localeCompare(b.report_date)),
      untracked: [...untracked].filter(Boolean).sort(),
      skipped
    }
  };
}

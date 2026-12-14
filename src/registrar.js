// The COMEX daily depository stock report, one workbook per metal. The sheet gives a report date, the
// activity date it is as of, the metal, and per-depository rows closing in TOTAL REGISTERED — where
// the WITHDRAWN column and the TOTAL TODAY column are the two figures the series keeps.
//
// COMEX publishes no cancellation column, so withdrawal stands in: both are metal leaving the
// deliverable stack. The label scan is on TOTAL REGISTERED, not a row index, because a depository
// count that changes would otherwise silently shift the totals.

import { MONTH_CODES, contractKey } from "./contracts.js";
import { metalRootForReport } from "./metals.js";
import { usDate } from "./dates.js";

const ROOT_BY_METAL = { GOLD: "GC", SILVER: "SI", COPPER: "HG" };
const rejection = (code, message) => ({ ok: false, rejection: { code, message } });

// The totals label differs by metal: `TOTAL REGISTERED` for gold and silver, `Total Registered
// (warranted)` for copper. Match on the word, not the case, and never on a row index.
const TOTALS = /^TOTAL REGISTERED\b/i;
/** Column indices in the report's own layout: WITHDRAWN and TOTAL TODAY on the totals row. */
const WITHDRAWN_COLUMN = 4;
const TOTAL_TODAY_COLUMN = 7;

const cell = (row, index) => (row?.[index] == null ? "" : String(row[index]).trim());

/** `Report Date: 12/11/2026` in either of the header cells → ISO, or null. */
function headerDate(rows, label) {
  for (const row of rows) {
    for (const value of row) {
      if (typeof value === "string" && value.toLowerCase().startsWith(label)) return usDate(value);
    }
  }
  return null;
}

/** The metal from the title row: gold and silver title themselves, copper as `COPPER - HIGH GRADE`. */
function metalOf(rows) {
  for (const row of rows) {
    const match = /^(GOLD|SILVER|COPPER)\b/.exec(cell(row, 0).toUpperCase());
    if (match) return match[1];
  }
  return null;
}

const number = (value) => {
  const text = String(value ?? "").replace(/,/g, "").trim();
  if (!text) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * Parse one workbook's sheets. `expected` is the root the file belongs to; a report naming a
 * different metal rejects rather than storing the wrong series under the right key.
 */
export function parseStockSheets(sheets, { expected = null, day } = {}) {
  const rows = (sheets ?? []).flatMap((sheet) => sheet.rows ?? []);
  if (!rows.length) return rejection("empty_workbook", "The stock workbook has no rows.");

  const metal = metalOf(rows);
  if (!metal) {
    const title = rows.map((row) => cell(row, 0)).find(Boolean) ?? "untitled";
    return rejection("no_metal", `The stock workbook names no tracked metal (title "${title}").`);
  }
  const root = metalRootForReport(metal);
  if (expected && root !== expected) return rejection("wrong_metal", `The workbook is ${metal}, expected ${expected}.`);

  const reportDate = headerDate(rows, "report date");
  const activityDate = headerDate(rows, "activity date");
  if (!reportDate || !activityDate) return rejection("no_dates", "The stock workbook carries no report or activity date.");

  const totals = rows.find((row) => TOTALS.test(cell(row, 0)));
  if (!totals) return rejection("no_totals", "The stock workbook has no TOTAL REGISTERED row.");
  const registered = number(totals[TOTAL_TODAY_COLUMN]);
  const withdrawn = number(totals[WITHDRAWN_COLUMN]) ?? 0;
  if (registered == null) return rejection("no_registered_total", "The totals row carries no registered figure.");

  const month = activityDate.slice(5, 7);
  const monthCode = Object.keys(MONTH_CODES)[Number(month) - 1];
  const contract = contractKey(root, `${monthCode}${activityDate.slice(2, 4)}`);
  // The file is overwritten daily, so its own activity date is the day it describes. A snapshot a day
  // behind is still a real observation of that older day, not an error.
  return {
    ok: true,
    document: {
      root, metal, contract, activity_date: activityDate, report_date: reportDate, registered, withdrawn,
      matches_expected: !day || activityDate === day
    }
  };
}

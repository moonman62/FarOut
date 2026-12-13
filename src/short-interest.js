// Short-interest cycle mapping and thresholds, pure over parsed rows.
//
// FINRA publishes the consolidated cycle as a flattened symbol (`BRKB`), not a ticker and not a CIK.
// The universe is the only key: a symbol maps through an exact universe ticker, the exchange file's
// alias for the CIK (every ticker it names, canonical and flattened), and then the flattened form,
// so `BRK.B` and `BRKA` are one issuer while a lookalike (`BRKC`) is never a prefix match.
//
// A print is only a signal against the prior retained cycle: the prior cycle's current position is
// the denominator, and the official signed `changePercent` is the change. Three floors then gate it
// — 20% change, 0.5% of float and days-to-cover 2 — and the ratio is the change over its statutory
// 20% threshold. `999.99` days-to-cover and zero ADV are states, not numbers: they are carried and
// named so a rank can tell "no ADV" from "2.4 days".
//
// The module is I/O-free; the source owns the universe, the prior raw bytes and the store.

/** A change must reach this percentage against the prior cycle. */
export const MIN_CHANGE_PCT = 20;
/** The change must move at least this share of the float. */
export const MIN_FLOAT_SHARE = 0.005;
/** Below this many days-to-cover a print is noise. */
export const MIN_DAYS_TO_COVER = 2;
/** The API's "no average volume" sentinel. */
export const DAYS_TO_COVER_SENTINEL = 999.99;

const NUMERIC_FIELDS = Object.freeze([
  "currentShortPositionQuantity", "previousShortPositionQuantity",
  "averageDailyVolumeQuantity", "daysToCoverQuantity"
]);
const OPTIONAL_NUMERIC_FIELDS = Object.freeze(["changePreviousNumber", "changePercent"]);
const REQUIRED_FIELDS = Object.freeze(["symbolCode", "issueName", "settlementDate", ...NUMERIC_FIELDS]);

/** A symbol's flattened form: uppercase, letters and digits only. `BRK.B` and `BRK-B` both give `BRKB`. */
export function flattenSymbol(value) {
  return String(value ?? "").trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
}

/** Split one CSV line, honouring double-quoted cells and doubled quotes. */
export function splitCsvLine(line) {
  const cells = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      cells.push(cell);
      cell = "";
    } else {
      cell += char;
    }
  }
  cells.push(cell);
  return cells;
}

const malformed = (message) => {
  throw new Error(message);
};

/**
 * Parse one validated cycle into typed rows. The live API is a JSON array; a CSV body is the
 * fallback and takes a quoted-safe split. Every required field is checked once per row and the
 * settlement is checked against the candidate, so a row from another cycle can never enter.
 */
export function parseCycleRows(text, item) {
  const settlement = item?.settlement_date ?? item?.settlementDate;
  if (!settlement) malformed("The FINRA cycle has no settlement date.");
  const trimmed = String(text ?? "").replace(/^\uFEFF/, "").trim();
  if (!trimmed) malformed("The FINRA cycle result is empty.");

  const parsed = trimmed.startsWith("[") || trimmed.startsWith("{")
    ? parseJsonRows(trimmed)
    : parseCsvRows(trimmed);

  return parsed.map((row, index) => normalizeRow(row, settlement, index));
}

function parseJsonRows(text) {
  let rows;
  try {
    rows = JSON.parse(text);
  } catch (err) {
    malformed(`The FINRA cycle result is malformed JSON: ${err.message}`);
  }
  if (!Array.isArray(rows)) malformed("The FINRA cycle result is not a JSON array.");
  if (!rows.length) malformed("The FINRA cycle result is empty.");
  return rows;
}

function parseCsvRows(text) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (!lines.length) malformed("The FINRA cycle result is empty.");
  const header = splitCsvLine(lines.shift()).map((name) => name.trim());
  for (const field of REQUIRED_FIELDS) {
    if (!header.includes(field)) malformed(`The FINRA cycle CSV header has no ${field}.`);
  }
  if (!lines.length) malformed("The FINRA cycle result has a header but no rows.");
  return lines.map((line, index) => {
    const cells = splitCsvLine(line);
    if (cells.length !== header.length) {
      malformed(`The FINRA cycle result row ${index + 2} has ${cells.length} fields, not ${header.length}.`);
    }
    return Object.fromEntries(header.map((name, column) => [name, cells[column]]));
  });
}

function normalizeRow(row, settlement, index) {
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    malformed(`The FINRA cycle result row ${index + 1} is not an object.`);
  }
  for (const field of REQUIRED_FIELDS) {
    if (row[field] === undefined || row[field] === null || row[field] === "") {
      malformed(`The FINRA cycle result row ${index + 1} has no ${field}.`);
    }
  }
  if (String(row.settlementDate) !== settlement) {
    malformed(`The FINRA cycle result row ${index + 1} settles ${row.settlementDate}, not ${settlement}.`);
  }
  const numbers = {};
  for (const field of NUMERIC_FIELDS) {
    const value = Number(row[field]);
    if (!Number.isFinite(value)) {
      malformed(`The FINRA cycle result row ${index + 1} has a non-numeric ${field}.`);
    }
    numbers[field] = value;
  }
  const changes = {};
  for (const field of OPTIONAL_NUMERIC_FIELDS) {
    if (row[field] === undefined || row[field] === null || row[field] === "") continue;
    const value = Number(row[field]);
    if (!Number.isFinite(value)) {
      malformed(`The FINRA cycle result row ${index + 1} has a non-numeric ${field}.`);
    }
    changes[field] = value;
  }
  // The API always ships both change columns; a fixture or a trimmed CSV may not. Derive the
  // absolute change, and the percentage only when the prior position can divide.
  const current = numbers.currentShortPositionQuantity;
  const previous = numbers.previousShortPositionQuantity;
  const changeShares = changes.changePreviousNumber ?? current - previous;
  const changePct = changes.changePercent
    ?? (previous > 0 ? ((current - previous) / previous) * 100 : NaN);
  return {
    symbol: String(row.symbolCode).trim().toUpperCase(),
    issue_name: String(row.issueName).trim(),
    settlement_date: settlement,
    current_short: current,
    previous_short: previous,
    change_shares: changeShares,
    change_pct: changePct,
    average_volume: numbers.averageDailyVolumeQuantity,
    days_to_cover: numbers.daysToCoverQuantity,
    stock_split: row.stockSplitFlag === "S",
    revision: row.revisionFlag === "R"
  };
}

/**
 * A quiet row versus a signal. The prior retained cycle supplies the position; the official
 * `changePercent` supplies the direction and ratio. Returns null when the print does not clear a
 * floor, or the signal facts when it does.
 *
 * `floatShares` may be unknown (0 or null): the 0.5% floor cannot be evaluated, so the gate passes
 * and the signal says so. The change and days-to-cover floors always apply.
 */
export function shortSignal(current, priorShort, { floatShares = null } = {}) {
  if (!current || !Number.isFinite(priorShort) || priorShort <= 0) return null;
  const changePct = Number(current.change_pct);
  if (!Number.isFinite(changePct) || Math.abs(changePct) < MIN_CHANGE_PCT) return null;

  const changeShares = current.current_short - priorShort;
  if (!Number.isFinite(changeShares) || changeShares === 0) return null;

  const float = Number(floatShares);
  const floatKnown = Number.isFinite(float) && float > 0;
  if (floatKnown && Math.abs(changeShares) / float < MIN_FLOAT_SHARE) return null;

  const sentinel = current.days_to_cover === DAYS_TO_COVER_SENTINEL;
  const zeroAdv = current.average_volume === 0;
  if (!sentinel && !zeroAdv && current.days_to_cover < MIN_DAYS_TO_COVER) return null;

  const direction = changePct > 0 ? "bullish" : "bearish";
  return {
    kind: changePct > 0 ? "short_interest_surge" : "short_interest_drop",
    direction,
    ratio: Math.abs(changePct) / MIN_CHANGE_PCT,
    change_pct: changePct,
    change_shares: changeShares,
    float_known: floatKnown,
    float_basis: floatKnown ? "sec_shares_outstanding_proxy" : null,
    float_share: floatKnown ? Math.abs(changeShares) / float : null,
    prior_short: priorShort,
    days_to_cover_state: sentinel ? "sentinel" : zeroAdv ? "no_adv" : "reported"
  };
}

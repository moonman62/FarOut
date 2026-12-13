// The FINRA equity short-interest domain: the official settlement/publication calendar, the one
// async bulk request that fetches a cycle, and the shape check the raw result must pass before a
// cycle is allowed to move the publication cursor.
//
// FINRA Rule 4560 settles short interest on the 15th and the last business day of each month (the
// prior business day when the 15th is not one) and compiles the print on the seventh business day
// after settlement. This module derives that calendar rather than polling daily. The API is keyless
// and JSON-only; a bulk request answers 202 with a status link, and polling that link ends at a
// signed S3 result (about twelve hours of validity). A 204 means the derived cycle is not published
// yet, which is a failure for this run, never an empty cycle.

import {
  FINRA_API_URL,
  FINRA_BACKOFF_MS,
  FINRA_MAX_ATTEMPTS,
  FINRA_MIN_REQUEST_INTERVAL_MS,
  FINRA_POLL_ATTEMPTS,
  FINRA_POLL_INTERVAL_MS,
  FINRA_RESULT_LIMIT,
  FINRA_USER_AGENT
} from "./config.js";
import { isTradingDay } from "./market-calendar.js";
import { splitCsvLine } from "./short-interest.js";

export { FINRA_API_URL };

const DAY_MS = 86_400_000;
const REQUEST_TIMEOUT_MS = 30_000;
const RESULT_TIMEOUT_MS = 120_000;
const JSON_ACCEPT = "application/json";
const RESULT_ACCEPT = "application/octet-stream, application/json, text/csv";
const REQUIRED_FIELDS = Object.freeze([
  "symbolCode", "issueName", "settlementDate", "currentShortPositionQuantity"
]);

const shift = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** The previous business day strictly before `day`. */
function previousBusinessDay(day) {
  let cursor = shift(day, -1);
  while (!isTradingDay(cursor)) cursor = shift(cursor, -1);
  return cursor;
}

/** The nth (1-based) business day strictly after `day`. */
export function addBusinessDays(day, count) {
  let cursor = day;
  for (let i = 0; i < count; i++) {
    cursor = shift(cursor, 1);
    while (!isTradingDay(cursor)) cursor = shift(cursor, 1);
  }
  return cursor;
}

/**
 * The month's two settlement dates, in order. The 15th is pulled back to the prior business day
 * when it is a weekend or holiday; the month-end date is the last business day.
 */
export function settlementDatesForMonth(year, month) {
  const fifteenth = `${year}-${String(month).padStart(2, "0")}-15`;
  const mid = isTradingDay(fifteenth) ? fifteenth : previousBusinessDay(fifteenth);
  let last = `${year}-${String(month).padStart(2, "0")}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, "0")}`;
  while (!isTradingDay(last)) last = previousBusinessDay(last);
  return mid === last ? [mid] : [mid, last];
}

/** The official publication day of a settlement: the seventh business day after it. */
export function publicationDateFor(settlement) {
  return addBusinessDays(settlement, 7);
}

/** Every cycle touching `year`, in publication order. */
export function cyclesForYear(year) {
  const cycles = [];
  for (let month = 1; month <= 12; month++) {
    for (const settlement_date of settlementDatesForMonth(year, month)) {
      cycles.push({ settlement_date, publication_date: publicationDateFor(settlement_date) });
    }
  }
  return cycles.sort((a, b) => a.publication_date.localeCompare(b.publication_date));
}

/**
 * Every cycle published inside `window`, oldest first. A backfill needs the oldest first so each
 * cycle's prior exists before it is compared.
 *
 * @param {{from:string, to:string}} window
 * @returns {Array<{settlement_date:string, publication_date:string}>}
 */
export function cyclesInWindow(window) {
  const floor = String(window.from).slice(0, 10);
  const ceiling = String(window.to).slice(0, 10);
  const first = Number(floor.slice(0, 4)) - 1;
  const last = Number(ceiling.slice(0, 4)) + 1;
  const cycles = [];
  for (let year = first; year <= last; year++) cycles.push(...cyclesForYear(year));
  return cycles
    .filter((cycle) => cycle.publication_date >= floor && cycle.publication_date <= ceiling)
    .sort((a, b) => a.publication_date.localeCompare(b.publication_date)
      || a.settlement_date.localeCompare(b.settlement_date));
}

/** The cycle immediately before `settlement`, even when it precedes a backfill window. */
export function previousCycle(settlement) {
  const year = Number(String(settlement).slice(0, 4));
  const before = [year - 1, year]
    .flatMap((value) => cyclesForYear(value))
    .filter((cycle) => cycle.settlement_date < settlement)
    .sort((a, b) => a.settlement_date.localeCompare(b.settlement_date));
  return before.at(-1) ?? null;
}

/**
 * The cycles due by `today` that the cursor has not taken. With no cursor only the latest due
 * cycle is offered, so a fresh install takes one print rather than a history. With a cursor every
 * cycle past it is offered in publication order, so missed publications catch up.
 */
export function dueCycles(today, cursor = null) {
  const year = Number(String(today).slice(0, 4));
  const cycles = [year - 1, year, year + 1]
    .flatMap((y) => cyclesForYear(y))
    .filter((cycle) => cycle.publication_date <= today && (!cursor || cycle.settlement_date > cursor));
  return cursor ? cycles : cycles.slice(-1);
}

const rejected = (message) => {
  throw new Error(message);
};

/**
 * Validate one raw cycle. The live API returns a JSON array; a CSV body is accepted as a fallback.
 * An empty body, an empty array, a malformed body, a missing required column or a row from another
 * settlement is a throw, so the intake outcome is an error and the cursor stays put.
 *
 * @returns {number} the row count
 */
export function validateCycleResult(bytes, item) {
  const text = String(bytes ?? "").trim();
  const settlement = item?.settlement_date ?? item?.settlementDate;
  if (!text) rejected("The FINRA cycle result is empty.");
  if (!settlement) rejected("The FINRA cycle has no settlement date.");

  if (text.startsWith("[") || text.startsWith("{")) {
    let rows;
    try {
      rows = JSON.parse(text);
    } catch (err) {
      rejected(`The FINRA cycle result is malformed JSON: ${err.message}`);
    }
    if (!Array.isArray(rows)) rejected("The FINRA cycle result is not a JSON array.");
    if (!rows.length) rejected("The FINRA cycle result is empty.");
    for (const [index, row] of rows.entries()) {
      if (!row || typeof row !== "object") rejected(`The FINRA cycle result row ${index + 1} is not an object.`);
      for (const field of REQUIRED_FIELDS) {
        if (!(field in row)) rejected(`The FINRA cycle result row ${index + 1} has no ${field}.`);
      }
      if (row.settlementDate !== settlement) {
        rejected(`The FINRA cycle result row ${index + 1} settles ${row.settlementDate}, not ${settlement}.`);
      }
    }
    return rows.length;
  }

  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const header = splitCsvLine(lines.shift()).map((name) => name.trim());
  const indices = new Map();
  for (const field of REQUIRED_FIELDS) {
    const index = header.indexOf(field);
    if (index < 0) rejected(`The FINRA cycle CSV header has no ${field}.`);
    indices.set(field, index);
  }
  if (!lines.length) rejected("The FINRA cycle result has a header but no rows.");
  for (const [index, line] of lines.entries()) {
    const fields = splitCsvLine(line);
    if (fields.length !== header.length) {
      rejected(`The FINRA cycle result row ${index + 2} has ${fields.length} fields, not ${header.length}.`);
    }
    if (fields[indices.get("settlementDate")] !== settlement) {
      rejected(`The FINRA cycle result row ${index + 2} settles ${fields[indices.get("settlementDate")]}, not ${settlement}.`);
    }
  }
  return lines.length;
}

/** A failed FINRA request that carries its HTTP status so callers can keep the cursor honest. */
export class FinraTransportError extends Error {
  constructor(status, message, { url } = {}) {
    super(message);
    this.name = "FinraTransportError";
    this.status = status;
    this.url = url ?? null;
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const retryable = (status) => status === 403 || status === 429 || status >= 500;

/**
 * A paced FINRA transport. One POST starts the bulk job, its check link is polled, and the signed
 * result is read as raw bytes. Every request reuses the same pace and backoff; the signed S3 link
 * takes no auth and is fetched exactly once per job.
 */
export function createFinraTransport({
  fetchImpl = globalThis.fetch,
  userAgent = FINRA_USER_AGENT,
  minIntervalMs = FINRA_MIN_REQUEST_INTERVAL_MS,
  maxAttempts = FINRA_MAX_ATTEMPTS,
  backoffMs = FINRA_BACKOFF_MS,
  pollAttempts = FINRA_POLL_ATTEMPTS,
  pollIntervalMs = FINRA_POLL_INTERVAL_MS,
  now = () => Date.now(),
  sleep = defaultSleep
} = {}) {
  if (typeof fetchImpl !== "function") throw new Error("The FINRA transport needs a fetch implementation.");
  if (!userAgent) throw new Error("The FINRA transport needs a declared User-Agent.");

  let nextRequestAt = 0;
  const requests = [];

  async function pace() {
    const at = now();
    if (at < nextRequestAt) await sleep(nextRequestAt - at);
    nextRequestAt = Math.max(now(), at) + minIntervalMs;
  }

  async function request(url, { method = "GET", body = null, accept = JSON_ACCEPT, timeout = REQUEST_TIMEOUT_MS } = {}) {
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await pace();
      requests.push(url);
      let response = null;
      try {
        response = await fetchImpl(url, {
          method,
          headers: {
            "User-Agent": userAgent,
            Accept: accept,
            ...(body == null ? {} : { "Content-Type": "application/json" })
          },
          ...(body == null ? {} : { body }),
          signal: AbortSignal.timeout(timeout)
        });
      } catch (err) {
        lastError = new FinraTransportError(0, `Network error for ${url}: ${err.message}`, { url });
      }
      if (response) {
        if (response.status === 204) return response;
        if (response.ok) return response;
        lastError = new FinraTransportError(response.status, `HTTP ${response.status} for ${url}`, { url });
        if (!retryable(response.status)) throw lastError;
      }
      if (attempt < maxAttempts) await sleep(backoffMs * 2 ** (attempt - 1));
    }
    throw lastError;
  }

  const bodyOf = (response) => response.json().catch(() => {
    throw new FinraTransportError(response.status, "The FINRA async status is not JSON.", { url: response.url });
  });

  return {
    requests,
    /**
     * Fetch one settlement cycle's raw result. `async` is the only bulk route; a 202 is followed to
     * its signed file and the bytes are returned untouched.
     */
    async shortInterest({ settlementDate, limit = FINRA_RESULT_LIMIT } = {}) {
      if (!settlementDate) throw new Error("A short-interest pull needs a settlementDate.");
      const body = JSON.stringify({
        limit,
        async: true,
        compareFilters: [{ fieldName: "settlementDate", fieldValue: settlementDate, compareType: "EQUAL" }]
      });
      const start = await request(FINRA_API_URL, { method: "POST", body });
      if (start.status === 204) {
        throw new FinraTransportError(204, `Settlement ${settlementDate} is not published yet.`, { url: FINRA_API_URL });
      }
      if (start.status === 200) {
        return { bytes: Buffer.from(await start.arrayBuffer()), name: `${settlementDate}.json` };
      }

      const startBody = await bodyOf(start);
      const checkStatusLink = startBody.checkStatusLink ?? start.headers.get("location");
      if (!checkStatusLink) {
        throw new FinraTransportError(start.status, "The FINRA async response has no status link.", { url: FINRA_API_URL });
      }

      let resultLink = null;
      for (let attempt = 1; attempt <= pollAttempts; attempt++) {
        await sleep(pollIntervalMs);
        const poll = await request(checkStatusLink, { accept: JSON_ACCEPT });
        // A queued job answers 202 or 204 with no body; it is not a result yet.
        if (poll.status === 202 || poll.status === 204) continue;
        const status = await bodyOf(poll);
        if (status.status === "failed") {
          throw new FinraTransportError(poll.status, `The FINRA async job failed for ${settlementDate}.`, { url: checkStatusLink });
        }
        if (status.status === "complete") {
          resultLink = status.resultLink;
          break;
        }
      }
      if (!resultLink) {
        throw new FinraTransportError(0, `The FINRA async job for ${settlementDate} never produced a result link.`, {
          url: checkStatusLink
        });
      }

      const result = await request(resultLink, { accept: RESULT_ACCEPT, timeout: RESULT_TIMEOUT_MS });
      const name = (() => {
        try {
          return decodeURIComponent(new URL(resultLink).pathname.split("/").pop() || "") || `${settlementDate}.json`;
        } catch {
          return `${settlementDate}.json`;
        }
      })();
      return { bytes: Buffer.from(await result.arrayBuffer()), name };
    }
  };
}

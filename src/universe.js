// Universe refresh: committed ticker snapshot plus watchlist -> CIK-keyed universe rows.
// The official SEC exchange file resolves tickers; CIK stays the join key. Names that
// leave the file are marked delisted and kept, so history outlives the symbol.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  isBroadSector,
  SEC_TICKER_FILE_URL,
  UNIVERSE_EXCHANGES,
  UNIVERSE_FILE_PATH,
  UNIVERSE_MIN_NAMES
} from "./config.js";
import { requireContact, secUserAgent } from "./contact.js";
import { transaction } from "./db.js";
import {
  activeUniverse,
  allTickerAliases,
  delistUniverseNotIn,
  replaceTickerAliases,
  setMetaValue,
  universeCounts,
  upsertUniverse,
  watchlistTickers
} from "./repo.js";
import { flattenSymbol } from "./short-interest.js";

const TICKER = /^[A-Z][A-Z0-9-]{0,9}$/;
const CIK = /^\d{1,10}$/;
const SOURCES = new Set(["committed", "watchlist"]);

export function canonicalTicker(raw) {
  return String(raw ?? "").trim().toUpperCase().replace(/\./g, "-");
}

function toPath(path) {
  return path instanceof URL ? fileURLToPath(path) : String(path);
}

/**
 * Parse a committed ticker file. One `TICKER` or `TICKER|sector` per line, `#` starts a comment.
 * The sector is a broad GICS sector, so the ledger's secondary benchmark survives a live filing;
 * it stays optional for the test fixtures. Returns normalized, de-duplicated entries and every bad
 * line, never throws.
 */
export function parseUniverseFile(text, { minNames = 1 } = {}) {
  const entries = [];
  const seen = new Set();
  const errors = [];
  const lines = String(text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/);

  lines.forEach((raw, index) => {
    const line = raw.split("#")[0].trim();
    if (!line) return;
    const [rawTicker, ...rest] = line.split("|");
    const ticker = canonicalTicker(rawTicker);
    const sector = rest.join("|").trim() || null;
    if (!TICKER.test(ticker)) {
      errors.push({ line: index + 1, reason: `"${line}" is not a valid ticker` });
      return;
    }
    if (sector && !isBroadSector(sector)) {
      errors.push({ line: index + 1, reason: `"${sector}" is not a known broad sector` });
      return;
    }
    if (seen.has(ticker)) return;
    seen.add(ticker);
    entries.push({ ticker, sector });
  });

  const tickers = entries.map((entry) => entry.ticker);
  if (!tickers.length) errors.push({ line: 0, reason: "the file has no tickers" });
  else if (tickers.length < minNames) errors.push({ line: 0, reason: `the file has ${tickers.length} tickers, expected at least ${minNames}` });
  return { tickers, entries, errors };
}

/** Validate the official exchange file and index it by canonical ticker. */
export function indexExchangeFile(body) {
  if (!body || !Array.isArray(body.fields) || !Array.isArray(body.data)) {
    throw new Error("The SEC ticker file is empty or malformed.");
  }
  const columns = {
    cik: body.fields.indexOf("cik"),
    name: body.fields.indexOf("name"),
    ticker: body.fields.indexOf("ticker"),
    exchange: body.fields.indexOf("exchange")
  };
  if (Object.values(columns).some((index) => index < 0)) {
    throw new Error("The SEC ticker file is missing expected columns.");
  }

  const allowed = new Set(UNIVERSE_EXCHANGES);
  const byTicker = new Map();
  for (const row of body.data) {
    if (!Array.isArray(row)) continue;
    const ticker = canonicalTicker(row[columns.ticker]);
    const exchange = String(row[columns.exchange] ?? "").trim();
    const cik = String(row[columns.cik] ?? "").trim().padStart(10, "0");
    if (!TICKER.test(ticker) || !CIK.test(cik) || !allowed.has(exchange) || byTicker.has(ticker)) continue;
    byTicker.set(ticker, { cik, ticker, name: String(row[columns.name] ?? "").trim(), exchange });
  }
  if (!byTicker.size) throw new Error("The SEC ticker file is empty or has no usable US exchange rows.");
  return byTicker;
}

/**
 * Every exchange-file ticker the stated CIK carries, as alias rows. Both the canonical form
 * (`BRK-B`) and the flattened one (`BRKB`) map to the CIK, because FINRA prints only the flattened
 * symbol. Rows need only a valid ticker and CIK; the exchange filter belongs to the universe itself.
 */
export function tickerAliases(body) {
  if (!body || !Array.isArray(body.fields) || !Array.isArray(body.data)) {
    throw new Error("The SEC ticker file is empty or malformed.");
  }
  const columns = {
    cik: body.fields.indexOf("cik"),
    ticker: body.fields.indexOf("ticker")
  };
  if (Object.values(columns).some((index) => index < 0)) {
    throw new Error("The SEC ticker file is missing expected columns.");
  }
  const aliases = new Map();
  for (const row of body.data) {
    if (!Array.isArray(row)) continue;
    const ticker = canonicalTicker(row[columns.ticker]);
    const cik = String(row[columns.cik] ?? "").trim().padStart(10, "0");
    if (!TICKER.test(ticker) || !CIK.test(cik)) continue;
    for (const symbol of [ticker, flattenSymbol(ticker)]) {
      if (symbol && !aliases.has(symbol)) aliases.set(symbol, { symbol, cik, ticker });
    }
  }
  return [...aliases.values()];
}

/**
 * Match committed and watchlisted tickers against the exchange index.
 * Committed membership wins when both sources name the same ticker. A committed entry may be a bare
 * ticker or `{ ticker, sector }`; only the committed sector is carried, never a guessed one.
 */
export function resolveUniverse({ committed, watchlist, exchange }) {
  const resolved = new Map();
  const unmatched = new Map();
  const committedEntries = committed.map((entry) => (typeof entry === "string" ? { ticker: entry, sector: null } : entry));
  const committedSet = new Set(committedEntries.map((entry) => canonicalTicker(entry.ticker)));
  const sectors = new Map(committedEntries.map((entry) => [canonicalTicker(entry.ticker), entry.sector ?? null]));

  const add = (rawTicker, source) => {
    const ticker = canonicalTicker(rawTicker);
    if (!TICKER.test(ticker)) {
      unmatched.set(`${source}:${ticker}`, { ticker, source });
      return;
    }
    const match = exchange.get(ticker);
    if (!match) {
      unmatched.set(`${source}:${ticker}`, { ticker, source });
      return;
    }
    const existing = resolved.get(match.cik);
    if (!existing || (existing.source === "watchlist" && source === "committed")) {
      resolved.set(match.cik, { ...match, sector: sectors.get(ticker) ?? null, source });
    }
  };

  for (const entry of committedEntries) add(entry.ticker, "committed");
  for (const ticker of watchlist) {
    const normalized = canonicalTicker(ticker);
    if (!committedSet.has(normalized)) add(ticker, "watchlist");
  }

  return {
    rows: [...resolved.values()].sort((a, b) => a.ticker.localeCompare(b.ticker)),
    unmatched: [...unmatched.values()].sort((a, b) => a.ticker.localeCompare(b.ticker) || a.source.localeCompare(b.source))
  };
}

export async function fetchExchangeFile({ fetchImpl = fetch, userAgent = null, url = SEC_TICKER_FILE_URL } = {}) {
  const res = await fetchImpl(url, {
    headers: { "User-Agent": userAgent ?? secUserAgent(requireContact()), Accept: "application/json" },
    signal: AbortSignal.timeout(20_000)
  });
  if (!res.ok) throw new Error(`The SEC ticker file returned HTTP ${res.status}.`);
  return res.json();
}

/**
 * Validate and apply a universe refresh.
 *
 * `dryRun` performs every read, resolution and would-delist calculation but writes
 * nothing. A thrown error means no rows or meta timestamps were changed.
 */
export async function refreshUniverse(db, {
  filePath = UNIVERSE_FILE_PATH,
  transport = { exchangeFile: () => fetchExchangeFile() },
  watchlist = undefined,
  now = new Date(),
  dryRun = false,
  minNames = undefined
} = {}) {
  const file = toPath(filePath);
  const floor = minNames ?? (file === UNIVERSE_FILE_PATH ? UNIVERSE_MIN_NAMES : 1);
  const text = await readFile(file, "utf8");
  const parsed = parseUniverseFile(text, { minNames: floor });
  if (parsed.errors.length) {
    const detail = parsed.errors.map((e) => `line ${e.line}: ${e.reason}`).join("; ");
    throw Object.assign(new Error(`Universe file ${file} is invalid: ${detail}`), { errors: parsed.errors });
  }

  const watched = (watchlist ?? watchlistTickers(db)).filter(Boolean);
  const exchangeFile = await transport.exchangeFile();
  const exchange = indexExchangeFile(exchangeFile);
  const aliases = tickerAliases(exchangeFile);
  const { rows, unmatched } = resolveUniverse({ committed: parsed.entries, watchlist: watched, exchange });
  const keep = new Set(rows.map((row) => row.cik));
  const wouldDelist = activeUniverse(db)
    .filter((row) => !keep.has(row.cik))
    .map(({ cik, ticker }) => ({ cik, ticker }));
  const at = now.toISOString();

  const report = {
    dry_run: Boolean(dryRun),
    file,
    file_tickers: parsed.tickers.length,
    watchlist_tickers: watched.length,
    resolved: rows.length,
    unmatched,
    delisted: wouldDelist,
    counts: universeCounts(db)
  };

  if (dryRun) return report;

  report.delisted = transaction(db, () => {
    replaceTickerAliases(db, aliases, at);
    for (const row of rows) {
      if (!SOURCES.has(row.source)) throw new Error(`Unknown universe source "${row.source}".`);
      upsertUniverse(db, row, at);
    }
    const delisted = delistUniverseNotIn(db, [...keep], at);
    setMetaValue(db, "universe_refreshed_at", at);
    return delisted;
  });
  report.counts = universeCounts(db);
  return report;
}

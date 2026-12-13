// The paper ledger's daily build. One call per trading day, after prices, before the day closes.
//
// Order matters and is fixed here: corrections first, then fills and closings on the day's close,
// then the AIX snapshot (before any new entry is created), then new picks and cohorts scheduled
// for the *next* close. Economic columns are written once; a later correction appends an event and
// a marker, never a rewritten fill. Unpriced rows wait and are then marked, never guessed.

import {
  BENCHMARK_SYMBOLS, LEDGER, LEDGER_RULES_VERSION, LIVE_METHODOLOGY_VERSION, sectorEtfFor
} from "./config.js";
import { getMetaValue } from "./repo.js";
import {
  allActorsWithEvidence, appendLedgerEvent, bookHasPositions, books, closeCohort, closePosition,
  closedCohortRows, closedPositionRows, cohortsDueExit, currentLiveSignals, dailyRanks,
  fillCohortEntry, fillPositionEntry, getIssuer, getUnpricedDay, insertBook, insertCohort,
  insertDailyRank, insertOutcome, insertPosition, latestDailyRank, ledgerDay, ledgerDayAxis,
  markCohortCorrected, markCohortUnpriced, markPositionCorrected, markPositionUnpriced,
  pendingCohortEntries, pendingPositionEntries, positionSignal, positionsDueExit,
  pricedPositionsForSide, rawClose, recordLedgerDay, signalsWithoutCohorts,
  uncorrectedCohorts, uncorrectedPositions
} from "./repo.js";
import { returnBetween } from "./prices.js";
import { addTradingDays, nextTradingDay } from "./market-calendar.js";
import { directionSign, ledgerEligible, rankIssuers, tierFor } from "./scoring.js";
import {
  excessReturn, hit, informationCoefficient, maxDrawdown, mean, median, netReturn, pickBook
} from "./ledger.js";

const dayOf = (timestamp) => String(timestamp).slice(0, 10);
const rulesVersionNow = (db) => getMetaValue(db, "ledger_rules_version") ?? LEDGER_RULES_VERSION;

/** Sector ETF for an issuer row, or null when the sector is unknown or unmapped. */
function sectorFor(issuer) {
  return issuer ? sectorEtfFor(issuer.sector) : null;
}

function benchmarkClose(db, symbol, day) {
  if (!symbol) return null;
  return rawClose(db, symbol, day);
}

/**
 * Fill one scheduled entry at its entry day's close.
 * @returns {"filled"|"unpriced"|"waiting"}
 */
function fillEntry(db, row, day, { kind }) {
  const entryClose = rawClose(db, row.ticker, row.entry_date);
  if (entryClose == null) {
    const settled = row.entry_date < day || Boolean(getUnpricedDay(db, row.ticker, row.entry_date));
    if (!settled) return "waiting";
    const reason = `unpriced entry ${row.entry_date}`;
    if (kind === "cohort") markCohortUnpriced(db, row.id, reason);
    else markPositionUnpriced(db, row.id, reason);
    return "unpriced";
  }

  const benchmarkEntry = benchmarkClose(db, row.benchmark_symbol, row.entry_date);
  const sectorEntry = benchmarkClose(db, row.sector_symbol, row.entry_date);
  if (kind === "cohort") fillCohortEntry(db, row.id, { entryClose, benchmarkEntry, sectorEntry });
  else fillPositionEntry(db, row.id, { entryClose, benchmarkEntry, sectorEntry });
  return "filled";
}

/**
 * Close one row at its exact horizon close. The issuer leg is direction-signed and charged the
 * round-trip cost; both benchmark legs are plain returns over the same window.
 * @returns {"closed"|"unpriced"|"waiting"}
 */
function closeRow(db, row, day, { kind }) {
  const exitClose = rawClose(db, row.ticker, row.exit_date);
  if (exitClose == null) {
    const settled = row.exit_date < day || Boolean(getUnpricedDay(db, row.ticker, row.exit_date));
    if (!settled) return "waiting";
    const reason = `unpriced exit ${row.exit_date}`;
    if (kind === "cohort") markCohortUnpriced(db, row.id, reason);
    else markPositionUnpriced(db, row.id, reason);
    return "unpriced";
  }

  // Split-adjusted gross, so a corporate action inside the horizon cannot fake the result.
  const gross = returnBetween(db, { ticker: row.ticker, from: row.entry_date, to: row.exit_date });
  if (gross == null) {
    if (kind === "cohort") markCohortUnpriced(db, row.id, "unusable close");
    else markPositionUnpriced(db, row.id, "unusable close");
    return "unpriced";
  }

  // `gross` is already a ratio from the raw closes; feed the helper a unit entry so it only has
  // to apply the direction sign and the round-trip cost.
  const issuerReturn = netReturn({
    direction: row.direction,
    entryClose: 1,
    exitClose: 1 + gross,
    costRate: row.cost_rate
  });
  const benchmarkReturn = row.benchmark_symbol
    ? returnBetween(db, { ticker: row.benchmark_symbol, from: row.entry_date, to: row.exit_date })
    : null;
  const sectorReturn = row.sector_symbol
    ? returnBetween(db, { ticker: row.sector_symbol, from: row.entry_date, to: row.exit_date })
    : null;
  const excess = excessReturn(issuerReturn, benchmarkReturn);
  const sectorExcess = sectorReturn == null ? null : excessReturn(issuerReturn, sectorReturn);
  const closes = {
    exitClose,
    benchmarkExit: benchmarkClose(db, row.benchmark_symbol, row.exit_date),
    sectorExit: benchmarkClose(db, row.sector_symbol, row.exit_date),
    issuerReturn,
    benchmarkReturn,
    excessReturn: excess,
    sectorReturn,
    sectorExcessReturn: sectorExcess
  };

  if (kind === "cohort") closeCohort(db, row.id, closes);
  else closePosition(db, row.id, closes);

  insertOutcome(db, {
    cohort_id: kind === "cohort" ? row.id : null,
    position_id: kind === "position" ? row.id : null,
    horizon_days: row.horizon_days,
    measured_at: `${row.exit_date}T23:59:59.000Z`,
    issuer_return: issuerReturn,
    benchmark_return: benchmarkReturn,
    excess_return: excess,
    hit: excess == null ? null : hit(excess),
    benchmark_symbol: row.benchmark_symbol ?? null,
    sector_symbol: row.sector_symbol ?? null,
    sector_return: sectorReturn,
    sector_excess_return: sectorExcess,
    rules_version: rulesVersionNow(db)
  });
  return "closed";
}

/**
 * Append a correction event for every cohort or pick whose source row a later 4/A or deletion
 * changed. The fills stay exactly as recorded; the marker says the evidence moved underneath.
 */
function appendCorrections(db, at) {
  let appended = 0;
  for (const row of uncorrectedCohorts(db)) {
    const kind = row.superseded_by ? "cohort_superseded" : "cohort_withdrawn";
    markCohortCorrected(db, row.id, { at, supersededBy: row.superseded_by });
    appendLedgerEvent(db, {
      at, kind, cohort_id: row.id, accession: row.accession,
      superseded_by: row.superseded_by,
      note: row.superseded_by
        ? "Source filing superseded by a later document."
        : "Source filing withdrawn after acceptance."
    });
    appended++;
  }
  for (const row of uncorrectedPositions(db)) {
    const kind = row.superseded_by ? "position_superseded" : "position_withdrawn";
    markPositionCorrected(db, row.id, { at, supersededBy: row.superseded_by });
    appendLedgerEvent(db, {
      at, kind, position_id: row.id, accession: row.accession,
      superseded_by: row.superseded_by,
      note: row.superseded_by
        ? "Source filing superseded by a later document."
        : "Source filing withdrawn after acceptance."
    });
    appended++;
  }
  return appended;
}

/**
 * Score the day and store the ranks. A day is materialised once: a later run (or a rebuild) reads
 * the stored rows and never rewrites them.
 */
function storeSnapshot(db, { day, now, log }) {
  const existing = ledgerDay(db, day);
  if (existing) {
    return {
      created: false,
      ranked: existing.ranked_count,
      long: existing.long_candidates,
      short: existing.short_candidates,
      priced: existing.priced_count,
      unpriced: existing.unpriced_count
    };
  }

  const groups = new Map();
  // Split adjustment reads the run's own day, so a backdated ledger day sees no later split.
  for (const signal of currentLiveSignals(db, { today: day })) {
    if (!groups.has(signal.ticker)) groups.set(signal.ticker, []);
    groups.get(signal.ticker).push(signal);
  }

  const rows = [];
  for (const [ticker, signals] of groups) {
    const issuer = getIssuer(db, ticker);
    if (issuer) rows.push({ issuer, signals });
  }

  const version = getMetaValue(db, "methodology_version") ?? LIVE_METHODOLOGY_VERSION;
  const ranked = rankIssuers(rows, allActorsWithEvidence(db), now, { version });
  let priced = 0;
  let unpriced = 0;

  ranked.forEach((entry, index) => {
    if (entry.score.components.priced) priced++;
    else unpriced++;
    insertDailyRank(db, {
      d: day,
      ticker: entry.issuer.ticker,
      aix: entry.score.aix,
      tier: tierFor(entry.score.aix),
      direction: entry.score.direction,
      components_json: JSON.stringify(entry.score.components),
      rank: index + 1,
      methodology_version: version,
      created_at: now.toISOString()
    });
  });

  const shaped = ranked.map((entry) => ({
    ticker: entry.issuer.ticker,
    aix: entry.score.aix,
    direction: entry.score.direction,
    components: entry.score.components
  }));
  const long = pickBook(shaped, "long").length;
  const short = pickBook(shaped, "short").length;
  const benchmarkPriced = BENCHMARK_SYMBOLS.some((symbol) => rawClose(db, symbol, day) != null) ? 1 : 0;

  recordLedgerDay(db, {
    d: day,
    created_at: now.toISOString(),
    rules_version: rulesVersionNow(db),
    ranked_count: ranked.length,
    long_candidates: long,
    short_candidates: short,
    priced_count: priced,
    unpriced_count: unpriced,
    benchmark_priced: benchmarkPriced,
    note: benchmarkPriced ? null : "SPY close missing; excess waits for a usable benchmark"
  });
  log(`Ledger snapshot ${day}: ${ranked.length} name(s) ranked, ${priced} priced, ${long} long / ${short} short candidate(s).`);
  return { created: true, ranked: ranked.length, long, short, priced, unpriced };
}

/** Create the day's two books from the stored snapshot, entries scheduled for the next close. */
function createBooks(db, { day, now }) {
  const ranks = dailyRanks(db, day).map((row) => ({
    ticker: row.ticker,
    aix: row.aix,
    direction: row.direction,
    components: JSON.parse(row.components_json || "{}")
  }));
  if (!ranks.length) return { long: 0, short: 0 };

  const entryDate = nextTradingDay(day);
  const created = { long: 0, short: 0 };

  for (const side of ["long", "short"]) {
    const picks = pickBook(ranks, side);
    if (!picks.length) continue;
    const bookId = insertBook(db, {
      d: day, side, rules_version: rulesVersionNow(db), notional: LEDGER.notional, created_at: now.toISOString()
    });
    if (!bookId || bookHasPositions(db, bookId)) continue;

    picks.forEach((pick, index) => {
      const issuer = getIssuer(db, pick.ticker);
      const signal = positionSignal(db, pick.ticker, side === "long" ? "bullish" : "bearish");
      for (const horizon of LEDGER.horizons) {
        insertPosition(db, {
          book_id: bookId,
          ticker: pick.ticker,
          rank: index + 1,
          aix: pick.aix,
          direction: pick.direction,
          signal_id: signal?.id ?? null,
          accession: signal?.accession ?? null,
          entry_date: entryDate,
          exit_date: addTradingDays(entryDate, horizon),
          horizon_days: horizon,
          benchmark_symbol: LEDGER.benchmark,
          sector_symbol: sectorFor(issuer),
          cost_rate: LEDGER.costRate,
          rules_version: rulesVersionNow(db),
          created_at: now.toISOString()
        });
      }
      created[side]++;
    });
  }
  return created;
}

/** Open the 5- and 20-day cohorts every current live signal is owed, at the next close. */
function openCohorts(db, { day, now }) {
  let opened = 0;
  for (const signal of signalsWithoutCohorts(db, { today: day })) {
    // A cohort is calibration evidence, so it opens only on a current row that could be acted on:
    // priced, identity resolved and eligible under the source's rule. Unresolved and non-fit rows
    // stay in the snapshot and the feed, and open here once a later replay makes them eligible.
    if (!ledgerEligible(signal)) continue;
    const observedDay = dayOf(signal.observed_at);
    const entryDate = nextTradingDay(observedDay);
    const issuer = getIssuer(db, signal.ticker);
    const rank = latestDailyRank(db, signal.ticker, observedDay > day ? day : observedDay);
    for (const horizon of LEDGER.horizons) {
      insertCohort(db, {
        signal_id: signal.id,
        row_key: signal.row_key,
        ticker: signal.ticker,
        direction: signal.direction,
        kind: signal.kind,
        observed_at: signal.observed_at,
        entry_date: entryDate,
        exit_date: addTradingDays(entryDate, horizon),
        horizon_days: horizon,
        accession: signal.accession,
        aix: rank?.aix ?? null,
        cost_rate: LEDGER.costRate,
        rules_version: rulesVersionNow(db),
        benchmark_symbol: LEDGER.benchmark,
        sector_symbol: sectorFor(issuer),
        created_at: now.toISOString()
      });
      opened++;
    }
  }
  return opened;
}

function fillPending(db, day) {
  const report = { filled: 0, unpriced: 0, waiting: 0 };
  for (const row of pendingCohortEntries(db, day)) report[fillEntry(db, row, day, { kind: "cohort" })]++;
  for (const row of pendingPositionEntries(db, day)) report[fillEntry(db, row, day, { kind: "position" })]++;
  return report;
}

function closeDue(db, day) {
  const report = { closed: 0, unpriced: 0, waiting: 0 };
  for (const row of cohortsDueExit(db, day)) report[closeRow(db, row, day, { kind: "cohort" })]++;
  for (const row of positionsDueExit(db, day)) report[closeRow(db, row, day, { kind: "position" })]++;
  return report;
}

/**
 * Build one ledger day.
 *
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {{day:string, now?:Date, log?:Function}} options
 */
export function runLedgerDay(db, { day, now = new Date(), log = () => {} } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`Ledger day must be YYYY-MM-DD, got "${day}".`);
  const at = now.toISOString();

  const corrections = appendCorrections(db, at);

  // The day's close fills and closes what was already scheduled; a snapshot never precedes them.
  const filledBefore = fillPending(db, day);
  const closedBefore = closeDue(db, day);

  const snapshot = storeSnapshot(db, { day, now, log });
  const booksCreated = createBooks(db, { day, now });
  const cohortsOpened = openCohorts(db, { day, now });

  // A backfilled signal's entry (or whole horizon) can already be past: settle it now.
  const filledAfter = fillPending(db, day);
  const closedAfter = closeDue(db, day);

  const total = (a, b, key) => a[key] + b[key];
  return {
    day,
    snapshot: snapshot.created,
    ranked: snapshot.ranked,
    priced: snapshot.priced,
    long_book: booksCreated.long,
    short_book: booksCreated.short,
    cohorts_opened: cohortsOpened,
    corrections,
    entries_filled: total(filledBefore, filledAfter, "filled"),
    entries_unpriced: total(filledBefore, filledAfter, "unpriced"),
    entries_waiting: total(filledBefore, filledAfter, "waiting"),
    closed: total(closedBefore, closedAfter, "closed"),
    close_unpriced: total(closedBefore, closedAfter, "unpriced"),
    close_waiting: total(closedBefore, closedAfter, "waiting")
  };
}

/* ---------------------------------------------------------------- metrics */

function drawdownFor(db, side) {
  const positions = pricedPositionsForSide(db, side);
  const dayAxis = ledgerDayAxis(db);
  if (!positions.length || !dayAxis.length) return { drawdown: 0, days: 0 };

  const bookDays = books(db, { side }).map((book) => book.d);
  const slot = LEDGER.notional / LEDGER.bookSize;
  const equity = [];

  for (const day of dayAxis) {
    const opened = bookDays.filter((bookDay) => bookDay <= day).length;
    let value = LEDGER.notional * opened;
    for (const position of positions) {
      if (position.book_d > day) continue;
      const end = position.state === "closed" && position.exit_date <= day ? position.exit_date : day;
      const gross = returnBetween(db, { ticker: position.ticker, from: position.entry_date, to: end });
      if (gross == null) continue;
      value += slot * (directionSign(position.direction) * gross - position.cost_rate);
    }
    equity.push(value);
  }
  return { drawdown: maxDrawdown(equity), days: equity.length };
}

function cohortMetrics(db, horizon) {
  const rulesVersion = rulesVersionNow(db);
  const rows = closedCohortRows(db, { horizon, rulesVersion });
  const excess = rows.map((row) => row.excess_return).filter((value) => value != null);
  const pairs = rows
    .filter((row) => row.aix != null && row.excess_return != null)
    .map((row) => ({ aix: row.aix, excess: row.excess_return }));
  const hits = excess.filter(hit).length;
  return {
    n: excess.length,
    mean_excess: mean(excess),
    median_excess: median(excess),
    hit_rate: excess.length ? hits / excess.length : 0,
    hits,
    ic: informationCoefficient(pairs),
    ic_n: pairs.length,
    mean_sector_excess: mean(rows.map((row) => row.sector_excess_return).filter((value) => value != null))
  };
}

function sideMetrics(db, side) {
  const rulesVersion = rulesVersionNow(db);
  const rows = closedPositionRows(db, { side, horizon: 5, rulesVersion });
  const excess = rows.map((row) => row.excess_return).filter((value) => value != null);
  return {
    n: excess.length,
    mean_excess: mean(excess),
    median_excess: median(excess),
    hit_rate: excess.length ? excess.filter(hit).length / excess.length : 0,
    ...drawdownFor(db, side)
  };
}

/**
 * The engine's read of the ledger so far. Ticket 09 turns this into the success read against the
 * pre-registered thresholds; here it is raw, with sample sizes so thin numbers stay labelled thin.
 */
export function ledgerMetrics(db) {
  return {
    rules_version: rulesVersionNow(db),
    cohorts: Object.fromEntries(LEDGER.horizons.map((horizon) => [horizon, cohortMetrics(db, horizon)])),
    books: { long: sideMetrics(db, "long"), short: sideMetrics(db, "short") }
  };
}

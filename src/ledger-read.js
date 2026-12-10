// Read model for the paper ledger: the HTTP-facing wrapper around the engine's raw metrics and
// rows. No writes, no invented numbers. The success read and kill clock are the pre-registered
// ADR-0006 thresholds applied to what the ledger actually recorded.

import { LEDGER, LEDGER_RULES_VERSION, LEDGER_SUCCESS } from "./config.js";
import {
  cohortCounts, dataMeta, getMetaValue, ledgerBookRows, ledgerCohortRows, ledgerDayAxis,
  ledgerEventCount, ledgerEvents, ledgerStartedOn, positionCounts, unpricedReasons
} from "./repo.js";
import { bookNotional } from "./ledger.js";
import { ledgerMetrics } from "./ledger-run.js";

const CORRECTION_LABELS = {
  cohort_superseded: "Cohort superseded",
  cohort_withdrawn: "Cohort withdrawn",
  position_superseded: "Pick superseded",
  position_withdrawn: "Pick withdrawn"
};

const rulesVersionNow = (db) => getMetaValue(db, "ledger_rules_version") ?? LEDGER_RULES_VERSION;

/** What kind of row this is: a correction outranks the engine state in the label. */
function rowLabel(row) {
  return row.superseded_at ? "superseded" : row.state;
}

const clamp01 = (value) => Math.max(0, Math.min(1, value));

/** The ledger's rules never leave the payload implicit. */
function envelope(db, extra) {
  const rulesVersion = rulesVersionNow(db);
  const meta = dataMeta(db);
  return {
    ...meta,
    rules_version: rulesVersion,
    paper: true,
    equal_weight: true,
    available: meta.source === "live",
    ...extra
  };
}

/**
 * Apply thin labels in place to the engine's metrics. Thin never hides a number; it says the
 * sample behind it is below the pre-registered floor. The combined book is the portfolio yardstick
 * the pre-registered read names: long plus short excess, weighted once, never counted twice.
 */
export function withThin(metrics) {
  for (const metric of Object.values(metrics.cohorts)) {
    metric.thin = metric.n < LEDGER_SUCCESS.thin_sample;
    metric.ic_thin = metric.ic_n < LEDGER_SUCCESS.thin_sample;
  }
  for (const metric of Object.values(metrics.books)) {
    metric.thin = metric.n < LEDGER_SUCCESS.thin_sample;
    metric.drawdown_thin = metric.days < LEDGER_SUCCESS.thin_drawdown_days;
  }
  const long = metrics.books.long;
  const short = metrics.books.short;
  const total = long.n + short.n;
  metrics.books.combined = {
    n: total,
    mean_excess: total ? (long.mean_excess * long.n + short.mean_excess * short.n) / total : 0,
    thin: total < LEDGER_SUCCESS.thin_sample
  };
  return metrics;
}

function met(comparator, value, target) {
  if (value == null) return false;
  return comparator === ">=" ? value >= target : value > target;
}

/** One pre-registered threshold with its progress, sample and thin label. */
function thresholdRow(definition, { value, n }) {
  return {
    ...definition,
    value,
    n,
    thin: n < LEDGER_SUCCESS.thin_sample,
    met: met(definition.comparator, value, definition.target),
    // A zero target has no meaningful ratio; the page renders those as a sign test instead.
    progress: definition.target > 0 && value != null ? clamp01(value / definition.target) : null
  };
}

/** The one verdict implementation, shared by the API read model and the `pnpm ledger` CLI. */
export function successRead(metrics, elapsedDays) {
  // Each threshold names the metric it reads and the horizon it reads it from, so a later 20-day
  // threshold needs no new branch here.
  const rows = LEDGER_SUCCESS.thresholds.map((definition) => {
    const cohorts = metrics.cohorts[definition.horizon];
    if (definition.metric === "cohorts") return thresholdRow(definition, { value: cohorts.n, n: cohorts.n });
    if (definition.metric === "mean_excess") return thresholdRow(definition, { value: cohorts.mean_excess, n: cohorts.n });
    if (definition.metric === "hit_rate") return thresholdRow(definition, { value: cohorts.hit_rate, n: cohorts.n });
    if (definition.metric === "ic") return thresholdRow(definition, { value: cohorts.ic, n: cohorts.ic_n });
    const portfolio = metrics.books.combined;
    return thresholdRow(definition, { value: portfolio.mean_excess, n: portfolio.n });
  });

  const ready = elapsedDays >= LEDGER_SUCCESS.window_days;
  const metCount = rows.filter((row) => row.met).length;
  return {
    window_days: LEDGER_SUCCESS.window_days,
    read_at_days: LEDGER_SUCCESS.window_days,
    elapsed_days: Math.min(elapsedDays, LEDGER_SUCCESS.window_days),
    remaining_days: Math.max(0, LEDGER_SUCCESS.window_days - elapsedDays),
    ready,
    status: ready ? (metCount === rows.length ? "pass" : "miss") : "pending",
    verdict: ready ? (metCount === rows.length ? "keep" : "retire the thesis") : "too early to read",
    due_in: Math.max(0, LEDGER_SUCCESS.window_days - elapsedDays),
    kill_in: Math.max(0, LEDGER_SUCCESS.kill_days - elapsedDays),
    met_count: metCount,
    threshold_count: rows.length,
    thresholds: rows
  };
}

function killClock(elapsedDays, startedOn, status) {
  const reached = elapsedDays >= LEDGER_SUCCESS.kill_days;
  return {
    limit_days: LEDGER_SUCCESS.kill_days,
    elapsed_days: Math.min(elapsedDays, LEDGER_SUCCESS.kill_days),
    days_remaining: Math.max(0, LEDGER_SUCCESS.kill_days - elapsedDays),
    reached,
    started_on: startedOn,
    triggered: reached && status !== "pass"
  };
}

function correctionEvents(db) {
  return ledgerEvents(db, 20).map((row) => ({
    at: row.at,
    kind: row.kind,
    label: CORRECTION_LABELS[row.kind] ?? row.kind,
    accession: row.accession,
    superseded_by: row.superseded_by,
    cohort_id: row.cohort_id,
    position_id: row.position_id,
    note: row.note
  }));
}

function unpriced(db, rulesVersion) {
  const items = unpricedReasons(db, rulesVersion);
  return {
    total: items.reduce((sum, row) => sum + row.cohorts + row.positions, 0),
    items
  };
}

/**
 * The shared verdict read: the recorded day axis, thin-labelled metrics, the 60-day read and the
 * 120-day kill clock. Both the HTTP read model and `pnpm ledger` call this, so they cannot drift.
 */
export function ledgerVerdict(db) {
  const days = ledgerDayAxis(db);
  const metrics = withThin(ledgerMetrics(db));
  const read = successRead(metrics, days.length);
  return {
    sessions: days.length,
    metrics,
    read,
    kill: killClock(days.length, ledgerStartedOn(db), read.status)
  };
}

/** The shared headline: rules version, counts, metrics, verdict and corrections. */
export function ledgerSummary(db) {
  const rulesVersion = rulesVersionNow(db);
  const { metrics, read, kill } = ledgerVerdict(db);
  const days = ledgerDayAxis(db);
  const counts = {
    days: days.length,
    last_day: days.at(-1) ?? null,
    cohorts: cohortCounts(db, rulesVersion),
    positions: positionCounts(db, rulesVersion),
    corrections: ledgerEventCount(db),
    unpriced: unpriced(db, rulesVersion)
  };

  return envelope(db, {
    empty: counts.days === 0 && counts.cohorts.open + counts.cohorts.closed + counts.cohorts.unpriced === 0
      && counts.positions.open + counts.positions.closed + counts.positions.unpriced === 0,
    thin_sample: LEDGER_SUCCESS.thin_sample,
    horizon_days: LEDGER.horizons,
    cost_rate: LEDGER.costRate,
    min_aix: LEDGER.minAix,
    counts,
    metrics,
    success_read: read,
    kill_clock: kill,
    corrections: correctionEvents(db)
  });
}

function mapPosition(row, rulesVersion) {
  return {
    id: row.id,
    book_id: row.book_id,
    d: row.book_d,
    side: row.side,
    ticker: row.ticker,
    rank: row.rank,
    aix: row.aix,
    direction: row.direction,
    entry_date: row.entry_date,
    entry_close: row.entry_close,
    exit_date: row.exit_date,
    exit_close: row.exit_close,
    horizon_days: row.horizon_days,
    issuer_return: row.issuer_return,
    benchmark_return: row.benchmark_return,
    excess_return: row.excess_return,
    sector_excess_return: row.sector_excess_return,
    state: row.state,
    label: rowLabel(row),
    unpriced_reason: row.unpriced_reason,
    superseded_at: row.superseded_at,
    superseded_by: row.superseded_by,
    rules_version: row.rules_version,
    stale_rules: row.rules_version !== rulesVersion
  };
}

/** Books with their positions, grouped and labelled. Long and short never share a section. */
export function ledgerBooks(db, { side = null, state = "all", limit = 100 } = {}) {
  const rows = ledgerBookRows(db, { side, state, limit });
  const rulesVersion = rulesVersionNow(db);
  const grouped = new Map();
  for (const row of rows) {
    if (!grouped.has(row.book_id)) {
      grouped.set(row.book_id, {
        id: row.book_id,
        d: row.book_d,
        side: row.side,
        rules_version: row.book_rules_version,
        stale_rules: row.book_rules_version !== rulesVersion,
        notional: row.notional,
        slot_notional: bookNotional(row.notional, LEDGER.bookSize),
        equal_weight: true,
        positions: []
      });
    }
    grouped.get(row.book_id).positions.push(mapPosition(row, rulesVersion));
  }
  return envelope(db, {
    side,
    state,
    limit,
    counts: positionCounts(db, rulesVersion),
    books: [...grouped.values()]
  });
}

function mapCohort(row, rulesVersion) {
  return {
    id: row.id,
    ticker: row.ticker,
    direction: row.direction,
    kind: row.kind,
    observed_at: row.observed_at,
    entry_date: row.entry_date,
    entry_close: row.entry_close,
    exit_date: row.exit_date,
    exit_close: row.exit_close,
    horizon_days: row.horizon_days,
    aix: row.aix,
    issuer_return: row.issuer_return,
    benchmark_return: row.benchmark_return,
    excess_return: row.excess_return,
    sector_excess_return: row.sector_excess_return,
    state: row.state,
    label: rowLabel(row),
    unpriced_reason: row.unpriced_reason,
    superseded_at: row.superseded_at,
    superseded_by: row.superseded_by,
    accession: row.accession,
    rules_version: row.rules_version,
    stale_rules: row.rules_version !== rulesVersion
  };
}

/** Cohorts across both horizons, with open, closed and unpriced state kept explicit. */
export function ledgerCohorts(db, { state = "all", horizon = null, limit = 100 } = {}) {
  const rows = ledgerCohortRows(db, { state, horizon, limit });
  const rulesVersion = rulesVersionNow(db);
  return envelope(db, {
    state,
    horizon,
    limit,
    counts: cohortCounts(db, rulesVersion),
    cohorts: rows.map((row) => mapCohort(row, rulesVersion))
  });
}

export { LEDGER_SUCCESS };

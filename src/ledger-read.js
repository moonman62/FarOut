// Read-only ledger surfaces for agents. The engine (ledger-run.js) builds the ledger; this module
// only reads it. The success read is measured against the thresholds pre-registered in ADR-0006,
// never re-derived from the data that happens to exist.
//
// A read is only "ready" after 60 materialised trading days. Before that it is `collecting`, and
// the page or agent is told the sample is thin rather than shown a verdict that could still move.

import { LEDGER, LEDGER_RULES_VERSION } from "./config.js";
import { getMetaValue } from "./repo.js";
import {
  books, cohortCounts, ledgerDayCount, listCohorts, positionCounts, positionsForBook
} from "./repo.js";
import { ledgerMetrics } from "./ledger-run.js";

/** ADR-0006 thresholds, verbatim. A later change bumps the ledger rules version. */
export const SUCCESS_THRESHOLDS = {
  minCohorts: 150,
  minHitRate: 0.52,
  minIc: 0.05,
  readAtDays: 60,
  killAtDays: 120
};

const rulesVersion = (db) => getMetaValue(db, "ledger_rules_version") ?? LEDGER_RULES_VERSION;

/**
 * The 60-day success read against every pre-registered threshold. `collecting` before the read
 * day, `pass` only when every criterion is met, `fail` when the read is due and one is not.
 */
export function successRead(db) {
  const days = ledgerDayCount(db);
  const metrics = ledgerMetrics(db);
  const fiveDay = metrics.cohorts[5] ?? { n: 0, mean_excess: 0, hit_rate: 0, ic: null };
  // Either direction's book can carry the portfolio leg; the read asks for a positive one.
  const portfolioExcess = Math.max(metrics.books.long.mean_excess, metrics.books.short.mean_excess);
  const portfolioN = metrics.books.long.n + metrics.books.short.n;

  const criteria = [
    {
      id: "cohorts", label: "Closed 5-day cohorts", target: SUCCESS_THRESHOLDS.minCohorts,
      actual: fiveDay.n, met: fiveDay.n >= SUCCESS_THRESHOLDS.minCohorts
    },
    {
      id: "mean_excess", label: "Mean 5-day excess return after costs", target: "> 0",
      actual: fiveDay.mean_excess, met: fiveDay.n > 0 && fiveDay.mean_excess > 0
    },
    {
      id: "hit_rate", label: "Hit rate", target: SUCCESS_THRESHOLDS.minHitRate,
      actual: fiveDay.hit_rate, met: fiveDay.n > 0 && fiveDay.hit_rate >= SUCCESS_THRESHOLDS.minHitRate
    },
    {
      id: "ic", label: "Information coefficient", target: SUCCESS_THRESHOLDS.minIc,
      actual: fiveDay.ic, sample: fiveDay.ic_n, met: fiveDay.ic != null && fiveDay.ic >= SUCCESS_THRESHOLDS.minIc
    },
    {
      id: "portfolio_excess", label: "Positive paper-book excess after costs", target: "> 0",
      actual: portfolioExcess, sample: portfolioN, met: portfolioN > 0 && portfolioExcess > 0
    }
  ];

  const ready = days >= SUCCESS_THRESHOLDS.readAtDays;
  const status = !ready ? "collecting" : criteria.every((criterion) => criterion.met) ? "pass" : "fail";
  return {
    rules_version: rulesVersion(db),
    status,
    ready,
    days_elapsed: days,
    read_at_days: SUCCESS_THRESHOLDS.readAtDays,
    days_to_read: Math.max(0, SUCCESS_THRESHOLDS.readAtDays - days),
    criteria,
    met: criteria.filter((criterion) => criterion.met).length,
    total: criteria.length,
    source_note: `Thresholds fixed in ADR-0006; a rules change bumps ${rulesVersion(db)} and restarts the count.`
  };
}

/** Days left before the 120-day kill, and whether the verdict has already killed the thesis. */
export function killClock(db, status = null) {
  const days = ledgerDayCount(db);
  const read = status ?? successRead(db).status;
  const due = days >= SUCCESS_THRESHOLDS.killAtDays;
  return {
    days_elapsed: days,
    kill_at_days: SUCCESS_THRESHOLDS.killAtDays,
    days_remaining: Math.max(0, SUCCESS_THRESHOLDS.killAtDays - days),
    status: due ? (read === "pass" ? "survived" : "kill_due") : "running"
  };
}

/** The whole ledger read: rules, counts and metrics with the pre-registered verdict. */
export function ledgerReport(db) {
  const read = successRead(db);
  return {
    rules_version: read.rules_version,
    rules: {
      min_aix: LEDGER.minAix,
      book_size: LEDGER.bookSize,
      horizons: LEDGER.horizons,
      cost_rate: LEDGER.costRate,
      benchmark: LEDGER.benchmark,
      notional: LEDGER.notional
    },
    counts: {
      cohorts: cohortCounts(db),
      positions: positionCounts(db),
      days: ledgerDayCount(db)
    },
    metrics: ledgerMetrics(db),
    success_read: read,
    kill_clock: killClock(db, read.status),
    thin_sample: !read.ready,
    note: read.ready
      ? null
      : `The success read opens after ${SUCCESS_THRESHOLDS.readAtDays} trading days; results exist only once a horizon closes.`
  };
}

/** Both paper books with their positions, newest book first. */
export function booksRead(db, { side = null, limit = 20 } = {}) {
  return books(db, { side }).slice(0, Math.max(1, Math.min(100, limit))).map((book) => ({
    ...book,
    positions: positionsForBook(db, book.id)
  }));
}

/** Cohorts with their state and outcome, for an agent to reason about the scoreboard. */
export function cohortsRead(db, options = {}) {
  return listCohorts(db, options);
}

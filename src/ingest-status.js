// Ingest health payload: what the last run did, whether it succeeded, and what is currently wrong.
// Reading it is how a silent nightly failure becomes visible.

import { INGEST_RESUME_COMMAND, INGEST_STALE_RUN_MINUTES } from "./config.js";
import {
  countLiveSignals,
  dataMeta,
  getMetaValue,
  ingestRunCounts,
  latestIngestRun,
  recentIngestErrors
} from "./repo.js";
import { filingCounts } from "./filings.js";

export function ingestStatus(db, { now = new Date(), staleMinutes = INGEST_STALE_RUN_MINUTES } = {}) {
  const lastRun = latestIngestRun(db);
  // A partial run is a bad night: the ledger stage failed even when the ingest completed, so it is
  // never reported as the last success.
  const lastSuccess = latestIngestRun(db, ["ok"]);
  const lastBadNight = latestIngestRun(db, ["partial", "failed"]);
  const running = lastRun?.status === "running" ? lastRun : null;
  const stale = running ? now.getTime() - Date.parse(running.started_at) > staleMinutes * 60_000 : false;
  const health = running
    ? (stale ? "stale" : "running")
    : !lastRun ? "never" : { failed: "failed", partial: "degraded", skipped: "skipped" }[lastRun.status] ?? "ok";
  // The cooldown is armed by a throttled run and cleared by `pnpm ingest:resume`.
  const cooldown = getMetaValue(db, "ingest_throttle_until");
  const throttled = Boolean(cooldown) && Date.parse(cooldown) > now.getTime();

  return {
    ...dataMeta(db),
    health,
    last_run: lastRun,
    last_success: lastSuccess,
    last_bad_night: lastBadNight,
    running: Boolean(running) && !stale,
    stale_running: stale,
    throttled,
    throttle_until: throttled ? cooldown : null,
    resume_command: throttled ? INGEST_RESUME_COMMAND : null,
    counts: {
      filings: filingCounts(db),
      live_signals: countLiveSignals(db),
      runs: ingestRunCounts(db)
    },
    errors: recentIngestErrors(db).map((row) => ({
      run_id: row.id,
      started_at: row.started_at,
      finished_at: row.finished_at,
      status: row.status,
      error: row.error
    }))
  };
}

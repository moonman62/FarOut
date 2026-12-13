// Ingest health payload: what the last run did, whether it succeeded, and what is currently wrong.
// Reading it is how a silent nightly failure becomes visible.

import { INGEST_RESUME_COMMAND, INGEST_STALE_RUN_MINUTES } from "./config.js";
import {
  countLiveSignals,
  dataMeta,
  getMetaValue,
  ingestRunCounts,
  latestIngestRun,
  recentIngestErrors,
  recentRunStages
} from "./repo.js";
import { filingCounts } from "./filings.js";
import { listSources } from "./sources/index.js";

const SOURCE_STAGE = "source:";

/**
 * Per-source health from each run's own `source:<id>` stage. A House failure is named beside EDGAR
 * instead of collapsing into one overall error, so the operator knows which source is out.
 */
function sourceHealth(runs) {
  const entries = new Map();
  const ensure = (id) => {
    if (!entries.has(id)) {
      entries.set(id, {
        source_id: id, health: "never", last_run: null, last_success: null, last_bad_night: null,
        polled: 0, fetched: 0, stored: 0, rejects: 0, needs_ocr: 0, error: null
      });
    }
    return entries.get(id);
  };
  for (const source of listSources()) {
    const entry = ensure(source.descriptor.id);
    entry.label = source.descriptor.label ?? source.descriptor.id;
  }

  for (const run of runs) {
    for (const [key, stage] of Object.entries(run.stages)) {
      if (!key.startsWith(SOURCE_STAGE)) continue;
      const entry = ensure(key.slice(SOURCE_STAGE.length));
      const summary = {
        id: run.id, started_at: run.started_at, finished_at: run.finished_at, status: run.status
      };
      if (!entry.last_run) {
        entry.last_run = summary;
        entry.health = stage.status === "failed" ? "failed"
          : stage.status === "skipped" ? "skipped" : "ok";
        entry.polled = stage.polled ?? 0;
        entry.fetched = stage.fetched ?? 0;
        entry.stored = stage.stored ?? 0;
        entry.rejects = stage.rejects ?? 0;
        entry.needs_ocr = stage.needs_ocr ?? 0;
        entry.error = stage.error ?? (run.status === "failed" ? run.error : null) ?? null;
      }
      if (!entry.last_success && run.status === "ok" && stage.status === "ok") entry.last_success = summary;
      if (!entry.last_bad_night && stage.status === "failed") {
        entry.last_bad_night = summary;
      }
    }
  }
  return [...entries.values()].sort((left, right) => left.source_id.localeCompare(right.source_id));
}

export function ingestStatus(db, { now = new Date(), staleMinutes = INGEST_STALE_RUN_MINUTES } = {}) {
  const lastRun = latestIngestRun(db);
  // A partial run is a bad night: the ledger stage failed even when the ingest completed, so it is
  // never reported as the last success.
  const lastSuccess = latestIngestRun(db, ["ok"]);
  const lastBadNight = latestIngestRun(db, ["partial", "failed"]);
  const running = lastRun?.status === "running" ? lastRun : null;
  const stale = running ? now.getTime() - Date.parse(running.started_at) > staleMinutes * 60_000 : false;
  // The cooldown is armed by a throttled run and cleared by `pnpm ingest:resume`. It outranks the
  // last run's own status: nothing will start while it is in force.
  const cooldown = getMetaValue(db, "ingest_throttle_until");
  const throttled = Boolean(cooldown) && Date.parse(cooldown) > now.getTime();
  const runs = recentRunStages(db);
  const health = throttled
    ? "throttled"
    : running
      ? (stale ? "stale" : "running")
      : !lastRun ? "never" : { failed: "failed", partial: "partial", skipped: "skipped" }[lastRun.status] ?? "ok";

  return {
    ...dataMeta(db),
    health,
    last_run: lastRun,
    last_success: lastSuccess,
    last_bad_night: lastBadNight,
    running: Boolean(running) && !stale,
    stale_running: stale,
    sources: sourceHealth(runs),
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

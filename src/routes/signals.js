import { allActorsWithEvidence, dataMeta, filterSignals, getSignal, signalsForIssuer } from "../repo.js";
import { scoreSignal } from "../scoring.js";
import { sendJson, sendError, intParam, parseQuery } from "../http.js";

export function register(router) {
  router.get("/api/v1/signals", ({ db, res, url }) => {
    const data = dataMeta(db);
    const q = parseQuery(url);
    const limit = intParam(q.limit, 25, { min: 1, max: 100 });
    const offset = intParam(q.offset, 0, { min: 0, max: 10_000 });
    const actors = actorsMap(db);
    const now = new Date();
    const rows = filterSignals(db, {
      lens: q.lens, kind: q.kind, direction: q.direction, ticker: q.ticker,
      since: q.since, min_strength: q.min_strength, limit, offset,
      today: now.toISOString().slice(0, 10)
    });
    const items = rows.map((s) => withEvidence(db, s, actors, now, data.methodology_version));
    sendJson(res, 200, { ...data, items, limit, offset, count: items.length });
  });

  router.get("/api/v1/signals/:id", ({ db, res, params }) => {
    const now = new Date();
    const signal = getSignal(db, Number(params.id), { today: now.toISOString().slice(0, 10) });
    if (!signal) return sendError(res, 404, "signal_not_found", "No such signal.");
    const data = dataMeta(db);
    sendJson(res, 200, {
      ...data,
      ...withEvidence(db, signal, actorsMap(db), now, data.methodology_version)
    });
  });
}

const actorsMap = (db) => new Map(allActorsWithEvidence(db).map((a) => [a.id, a]));

/**
 * Signal evidence through the database's selected version. Peers are the ticker's other signals so
 * cluster and repeat inputs are the same ones the issuer score sees.
 */
export function withEvidence(db, signal, actors, now, version, peers = null) {
  const actor = signal.actor_id ? actors.get(signal.actor_id) : null;
  const peerRows = peers ?? signalsForIssuer(db, signal.ticker, { today: now.toISOString().slice(0, 10) });
  const scored = scoreSignal(
    signal, actor, now, signal.entry_price ?? signal.price_at_disclosure,
    { version, peers: peerRows, sector: signal.sector }
  );
  return {
    ...signal,
    // Fit is derived from the live assignments at score time; the stored column is only a snapshot
    // and may be stale, so the payload carries the derived answer.
    committee_fit: scored.components.committee_fit ?? signal.committee_fit,
    in_index: scored.inIndex,
    priced: scored.priced,
    pipeline_path: "/api/v1/signals",
    components: scored.components,
    reasons: scored.reasons,
    methodology_version: version,
    evidence: {
      quality: round(scored.quality),
      recency: round(scored.recency),
      weight: round(scored.weight),
      age_days: Math.round(scored.ageDays),
      lag_days: Math.round(scored.lagDays),
      edge_remaining: round(scored.edgeRemaining),
      in_index: scored.inIndex,
      eligible: scored.eligible
    }
  };
}

const round = (n) => Math.round(n * 1000) / 1000;

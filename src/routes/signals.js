import { filterSignals, getSignal, listActors } from "../repo.js";
import { METHODOLOGY_VERSION } from "../config.js";
import { scoreSignal } from "../scoring.js";
import { sendJson, sendError, intParam, parseQuery } from "../http.js";

export function register(router) {
  router.get("/api/v1/signals", ({ db, res, url }) => {
    const q = parseQuery(url);
    const limit = intParam(q.limit, 25, { min: 1, max: 100 });
    const offset = intParam(q.offset, 0, { min: 0, max: 10_000 });
    const actors = new Map(listActors(db, { limit: 100 }).map((a) => [a.id, a]));
    const rows = filterSignals(db, {
      lens: q.lens, kind: q.kind, direction: q.direction, ticker: q.ticker,
      since: q.since, min_strength: q.min_strength, limit, offset
    });
    const items = rows.map((s) => withEvidence(s, actors));
    sendJson(res, 200, { items, limit, offset, count: items.length, methodology_version: METHODOLOGY_VERSION, demo: true });
  });

  router.get("/api/v1/signals/:id", ({ db, res, params }) => {
    const signal = getSignal(db, Number(params.id));
    if (!signal) return sendError(res, 404, "signal_not_found", "No such signal.");
    sendJson(res, 200, withEvidence(signal, new Map(listActors(db, { limit: 100 }).map((a) => [a.id, a]))));
  });
}

export function withEvidence(signal, actors, now = new Date()) {
  const actor = signal.actor_id ? actors.get(signal.actor_id) : null;
  const scored = scoreSignal(signal, actor, now, signal.price_at_disclosure);
  return {
    ...signal,
    pipeline_path: "/api/v1/signals",
    evidence: {
      quality: round(scored.quality),
      recency: round(scored.recency),
      weight: round(scored.weight),
      age_days: Math.round(scored.ageDays),
      lag_days: Math.round(scored.lagDays),
      edge_remaining: round(scored.edgeRemaining),
      eligible: scored.eligible
    }
  };
}

const round = (n) => Math.round(n * 1000) / 1000;

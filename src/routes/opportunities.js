import { actorsWithEvidence, dataMeta, issuerSignalGroups, isWatched, topSignalTitle } from "../repo.js";
import { rankIssuers } from "../scoring.js";
import { sendJson, intParam, parseQuery } from "../http.js";

export function register(router) {
  router.get("/api/v1/opportunities", ({ db, res, url }) => {
    const data = dataMeta(db);
    const q = parseQuery(url);
    const actors = actorsWithEvidence(db, { limit: 100 });
    // One version per response: rows from a live database score under aix-2, demo rows under aix-1,
    // and the two are never compared in one ranking.
    const now = new Date();
    let ranked = rankIssuers(issuerSignalGroups(db, { today: now.toISOString().slice(0, 10) }), actors, now, { version: data.methodology_version });
    const total = ranked.length;

    if (q.lens) ranked = ranked.filter((r) => r.score.lenses.includes(q.lens));
    if (q.tier) ranked = ranked.filter((r) => r.score.tier === q.tier);
    if (q.direction) ranked = ranked.filter((r) => r.score.direction === q.direction);
    if (q.sector) ranked = ranked.filter((r) => r.issuer.sector === q.sector);
    if (q.min_aix) ranked = ranked.filter((r) => r.score.aix >= Number(q.min_aix));
    if (q.q) {
      const needle = q.q.toLowerCase();
      ranked = ranked.filter((r) => r.issuer.ticker.toLowerCase().includes(needle) || r.issuer.name.toLowerCase().includes(needle));
    }
    if (q.sort === "freshness") ranked.sort((a, b) => b.score.components.freshness - a.score.components.freshness);
    else if (q.sort === "lag") ranked.sort((a, b) => b.score.components.lag_days - a.score.components.lag_days);

    const limit = intParam(q.limit, 25, { min: 1, max: 100 });
    const offset = intParam(q.offset, 0, { min: 0, max: 10_000 });
    const items = ranked.slice(offset, offset + limit).map(({ issuer, score }) => ({
      ticker: issuer.ticker,
      name: issuer.name,
      sector: issuer.sector,
      aix: score.aix,
      tier: score.tier,
      direction: score.direction,
      confidence: score.confidence,
      consensus_gap: score.consensus_gap,
      signal_count: score.eligible_count,
      unpriced_count: score.unpriced_count ?? 0,
      lenses: score.lenses,
      top_signal: topSignalTitle(db, issuer.ticker),
      components: score.components,
      reasons: score.reasons,
      priced_since: score.priced_since,
      watched: isWatched(db, issuer.ticker),
      methodology_version: data.methodology_version
    }));
    sendJson(res, 200, { ...data, items, total, limit, offset, generated_at: new Date().toISOString() });
  });
}

function topSignal(ticker, db) {
  return topSignalTitle(db, ticker);
}

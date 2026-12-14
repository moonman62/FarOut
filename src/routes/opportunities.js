import { sendJson, intParam, parseQuery } from "../http.js";
import { rankedTape, watchState } from "../reads.js";

export function register(router) {
  router.get("/api/v1/opportunities", ({ db, res, url }) => {
    const q = parseQuery(url);
    const limit = intParam(q.limit, 25, { min: 1, max: 100 });
    const offset = intParam(q.offset, 0, { min: 0, max: 10_000 });

    const { data, total, rows } = rankedTape(db, {
      limit, offset, withTitle: true,
      apply: (ranked) => {
        let rows_ = ranked;
        if (q.lens) rows_ = rows_.filter((r) => r.score.lenses.includes(q.lens));
        if (q.tier) rows_ = rows_.filter((r) => r.score.tier === q.tier);
        if (q.direction) rows_ = rows_.filter((r) => r.score.direction === q.direction);
        if (q.sector) rows_ = rows_.filter((r) => r.issuer.sector === q.sector);
        if (q.min_aix) rows_ = rows_.filter((r) => r.score.aix >= Number(q.min_aix));
        if (q.q) {
          const needle = q.q.toLowerCase();
          rows_ = rows_.filter((r) => r.issuer.ticker.toLowerCase().includes(needle) || r.issuer.name.toLowerCase().includes(needle));
        }
        if (q.sort === "freshness") rows_.sort((a, b) => b.score.components.freshness - a.score.components.freshness);
        else if (q.sort === "lag") rows_.sort((a, b) => b.score.components.lag_days - a.score.components.lag_days);
        return rows_;
      }
    });

    const watched = watchState(db);
    const items = rows.map(({ issuer, score, title }) => ({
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
      top_signal: title,
      components: score.components,
      reasons: score.reasons,
      priced_since: score.priced_since,
      watched: watched(issuer.ticker),
      methodology_version: data.methodology_version
    }));
    sendJson(res, 200, { ...data, items, total, limit, offset, generated_at: new Date().toISOString() });
  });
}

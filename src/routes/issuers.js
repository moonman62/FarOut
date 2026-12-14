import { buildDossier } from "../dossier.js";
import { sendJson, sendError, intParam, parseQuery } from "../http.js";
import { rankedTape, watchState } from "../reads.js";

export function register(router) {
  router.get("/api/v1/issuers", ({ db, res, url }) => {
    const q = parseQuery(url);
    const limit = intParam(q.limit, 50, { min: 1, max: 100 });
    const offset = intParam(q.offset, 0, { min: 0, max: 10_000 });

    const { data, total, rows } = rankedTape(db, {
      limit, offset,
      apply: (ranked) => {
        let rows_ = ranked;
        if (q.q) {
          const needle = q.q.toLowerCase();
          rows_ = rows_.filter((r) => r.issuer.ticker.toLowerCase().includes(needle) || r.issuer.name.toLowerCase().includes(needle));
        }
        if (q.sector) rows_ = rows_.filter((r) => r.issuer.sector === q.sector);
        return rows_;
      }
    });

    const watched = watchState(db);
    sendJson(res, 200, {
      items: rows.map(({ issuer, score }) => ({
        ticker: issuer.ticker, name: issuer.name, sector: issuer.sector, aix: score.aix,
        tier: score.tier, direction: score.direction, signal_count: score.eligible_count,
        watched: watched(issuer.ticker)
      })),
      total,
      ...data
    });
  });

  router.get("/api/v1/issuers/:ticker", ({ db, res, params }) => {
    const dossier = buildDossier(db, params.ticker);
    if (!dossier) return sendError(res, 404, "issuer_not_found", `No issuer ${params.ticker.toUpperCase()} in the universe.`);
    sendJson(res, 200, dossier);
  });

  router.get("/api/v1/issuers/:ticker/brief", ({ db, res, params }) => {
    const dossier = buildDossier(db, params.ticker);
    if (!dossier) return sendError(res, 404, "issuer_not_found", `No issuer ${params.ticker.toUpperCase()} in the universe.`);
    sendJson(res, 200, dossier.brief);
  });
}

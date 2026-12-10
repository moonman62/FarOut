import { buildDossier } from "../dossier.js";
import { actorsWithEvidence, dataMeta, isWatched, issuerSignalGroups } from "../repo.js";
import { rankIssuers } from "../scoring.js";
import { sendJson, sendError, intParam, parseQuery } from "../http.js";

export function register(router) {
  router.get("/api/v1/issuers", ({ db, res, url }) => {
    const data = dataMeta(db);
    const q = parseQuery(url);
    const actors = actorsWithEvidence(db, { limit: 100 });
    const now = new Date();
    let ranked = rankIssuers(issuerSignalGroups(db, { today: now.toISOString().slice(0, 10) }), actors, now, { version: data.methodology_version });
    if (q.q) {
      const needle = q.q.toLowerCase();
      ranked = ranked.filter((r) => r.issuer.ticker.toLowerCase().includes(needle) || r.issuer.name.toLowerCase().includes(needle));
    }
    if (q.sector) ranked = ranked.filter((r) => r.issuer.sector === q.sector);
    const limit = intParam(q.limit, 50, { min: 1, max: 100 });
    const offset = intParam(q.offset, 0, { min: 0, max: 10_000 });
    sendJson(res, 200, {
      items: ranked.slice(offset, offset + limit).map(({ issuer, score }) => ({
        ticker: issuer.ticker, name: issuer.name, sector: issuer.sector, aix: score.aix,
        tier: score.tier, direction: score.direction, signal_count: score.eligible_count,
        watched: isWatched(db, issuer.ticker)
      })),
      total: ranked.length,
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

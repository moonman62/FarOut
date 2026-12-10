import {
  actorsWithEvidence, addWatch, dataMeta, getIssuer, isWatched, removeWatch, signalsForIssuer,
  universeByTicker, watchlist
} from "../repo.js";
import { scoreIssuer } from "../scoring.js";
import { sendJson, sendError, readJson } from "../http.js";

export function register(router) {
  router.get("/api/v1/watchlist", ({ db, res }) => {
    const data = dataMeta(db);
    const actors = new Map(actorsWithEvidence(db, { limit: 100 }).map((a) => [a.id, a]));
    const now = new Date();
    const items = [];
    for (const row of watchlist(db)) {
      const issuer = getIssuer(db, row.ticker);
      if (!issuer) {
        const pending = universeByTicker(db, row.ticker);
        if (!pending) continue;
        items.push({
          ticker: pending.ticker, name: pending.name, sector: pending.sector, note: row.note,
          added_at: row.created_at, aix: 0, tier: "ambient", direction: "neutral",
          confidence: 0, reasons: ["No live filings on this name yet."], pending: true,
          methodology_version: data.methodology_version
        });
        continue;
      }
      const score = scoreIssuer(
        issuer, signalsForIssuer(db, issuer.ticker, { today: now.toISOString().slice(0, 10) }), now,
        issuer.price_now ?? issuer.price, actors,
        { version: data.methodology_version }
      );
      items.push({
        ticker: issuer.ticker, name: issuer.name, sector: issuer.sector, note: row.note,
        added_at: row.created_at, aix: score.aix, tier: score.tier, direction: score.direction,
        confidence: score.confidence, reasons: score.reasons, components: score.components,
        signal_count: score.eligible_count, unpriced_count: score.unpriced_count ?? 0,
        methodology_version: data.methodology_version
      });
    }
    sendJson(res, 200, { ...data, items, count: items.length });
  });

  router.post("/api/v1/watchlist", async ({ db, res, req }) => {
    let body;
    try { body = await readJson(req); } catch (err) { return sendError(res, err.status ?? 400, "bad_body", err.message); }
    const ticker = String(body.ticker ?? "").toUpperCase();
    if (!ticker) return sendError(res, 400, "ticker_required", "Body needs a ticker.");
    const issuer = getIssuer(db, ticker);
    if (!issuer && !universeByTicker(db, ticker)) {
      return sendError(res, 404, "issuer_not_found", `No issuer or active universe name ${ticker}.`);
    }
    const note = body.note ? String(body.note).slice(0, 200) : null;
    addWatch(db, ticker, note, new Date().toISOString());
    sendJson(res, 201, { ...dataMeta(db), ticker, watched: true, note });
  });

  router.del("/api/v1/watchlist/:ticker", ({ db, res, params }) => {
    if (!isWatched(db, params.ticker)) return sendError(res, 404, "not_watched", "Ticker is not on the watchlist.");
    removeWatch(db, params.ticker);
    res.writeHead(204, { "Cache-Control": "no-store" });
    res.end();
  });
}

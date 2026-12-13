import { dataMeta } from "../repo.js";
import { filingCounts, listFilings } from "../filings.js";
import { identityQueue, identityQueueCount, identityQueueRow, resolveActorToMember } from "../identity.js";
import { intParam, parseQuery, readJson, sendJson, sendError } from "../http.js";

export const STATES = ["fetched", "parsed", "needs_ocr", "rejected", "superseded", "deleted"];

export function register(router) {
  router.get("/api/v1/filings", ({ db, res, url }) => {
    const q = parseQuery(url);
    const state = STATES.includes(q.state) ? q.state : undefined;
    const limit = intParam(q.limit, 50, { min: 1, max: 100 });
    const offset = intParam(q.offset, 0, { min: 0, max: 10_000 });
    const items = listFilings(db, { state, ticker: q.ticker, limit, offset });
    sendJson(res, 200, {
      ...dataMeta(db),
      items,
      counts: filingCounts(db),
      queue_count: identityQueueCount(db),
      limit,
      offset,
      count: items.length
    });
  });

  /** The filers the official list could not resolve, for the inbox review queue. */
  router.get("/api/v1/filings/queue", ({ db, res, url }) => {
    const q = parseQuery(url);
    const items = identityQueue(db, {
      state: q.state === "resolved" ? "resolved" : "open",
      limit: intParam(q.limit, 100, { min: 1, max: 200 }),
      offset: intParam(q.offset, 0, { min: 0, max: 10_000 })
    });
    sendJson(res, 200, { ...dataMeta(db), items, count: items.length, open: identityQueueCount(db) });
  });

  /** Resolve a queue row by its own id; the actor is read from the row. */
  router.post("/api/v1/filings/queue/:id/resolve", async ({ db, res, req, params }) => {
    const row = identityQueueRow(db, params.id);
    if (!row) return sendError(res, 404, "queue_row_not_found", "No such queue row.");
    let body;
    try { body = await readJson(req); } catch (err) { return sendError(res, err.status ?? 400, "bad_body", err.message); }
    const bioguideId = String(body.bioguide_id ?? "").trim();
    if (!bioguideId) return sendError(res, 400, "bioguide_required", "Body needs a bioguide_id.");
    try {
      const result = resolveActorToMember(db, {
        actorId: row.actor_id, bioguideId, at: new Date().toISOString()
      });
      sendJson(res, 200, { ...dataMeta(db), ...result });
    } catch (err) {
      sendError(res, err.status ?? 500, err.code ?? "resolve_failed", err.message);
    }
  });
}

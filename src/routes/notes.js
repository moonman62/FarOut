import { addNote, dataMeta, deleteNote, getIssuer, listNotes } from "../repo.js";
import { sendJson, sendError, readJson } from "../http.js";

export function register(router) {
  router.get("/api/v1/issuers/:ticker/notes", ({ db, res, params }) => {
    if (!getIssuer(db, params.ticker)) return sendError(res, 404, "issuer_not_found", "No such issuer.");
    sendJson(res, 200, { ...dataMeta(db), items: listNotes(db, params.ticker) });
  });

  router.post("/api/v1/notes", async ({ db, res, req }) => {
    const body = await readJson(req).catch((err) => ({ __err: err }));
    if (body.__err) return sendError(res, 400, "bad_body", body.__err.message);
    const ticker = String(body.ticker ?? "").toUpperCase();
    const text = String(body.body ?? "").trim();
    if (!ticker) return sendError(res, 400, "ticker_required", "Body needs a ticker.");
    if (text.length < 3) return sendError(res, 400, "note_too_short", "Note must be at least 3 characters.");
    if (text.length > 4000) return sendError(res, 400, "note_too_long", "Note must be at most 4000 characters.");
    if (!getIssuer(db, ticker)) return sendError(res, 404, "issuer_not_found", `No issuer ${ticker}.`);
    const sourceUrl = body.source_url ? String(body.source_url) : null;
    if (sourceUrl && !/^https?:\/\//.test(sourceUrl)) return sendError(res, 400, "bad_source_url", "Source URL must be http(s).");
    const rawConfidence = Number(body.confidence ?? 0.5);
    const confidence = Number.isFinite(rawConfidence) ? Math.min(1, Math.max(0, rawConfidence)) : 0.5;
    const note = addNote(db, {
      ticker, body: text, author: String(body.author ?? "desk").slice(0, 40),
      source_url: sourceUrl, confidence, created_at: new Date().toISOString()
    });
    sendJson(res, 201, { ...note, ...dataMeta(db) });
  });

  router.del("/api/v1/notes/:id", ({ db, res, params }) => {
    if (!deleteNote(db, Number(params.id))) return sendError(res, 404, "note_not_found", "No such note.");
    res.writeHead(204, { "Cache-Control": "no-store" });
    res.end();
  });
}

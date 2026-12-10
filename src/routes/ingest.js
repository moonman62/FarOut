import { ingestStatus } from "../ingest-status.js";
import { sendJson } from "../http.js";

export function register(router) {
  router.get("/api/v1/ingest/status", ({ db, res }) => {
    sendJson(res, 200, ingestStatus(db));
  });
}

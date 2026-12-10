import { calibrationReport } from "../calibration.js";
import { dataMeta } from "../repo.js";
import { sendJson } from "../http.js";

// Read-only pre-go-live calibration read: per-role evidence, the last backfill, and the biases.
export function register(router) {
  router.get("/api/v1/calibration", ({ db, res }) => {
    sendJson(res, 200, { ...dataMeta(db), ...calibrationReport(db) });
  });
}

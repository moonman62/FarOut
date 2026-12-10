import { dataMeta, listAlerts, markAlertsRead } from "../repo.js";
import { sendJson, readJson, intParam, parseQuery } from "../http.js";

export function register(router) {
  router.get("/api/v1/alerts", ({ db, res, url }) => {
    const q = parseQuery(url);
    const items = listAlerts(db, { unread_only: q.unread_only === "true", limit: intParam(q.limit, 50, { min: 1, max: 100 }) });
    sendJson(res, 200, { ...dataMeta(db), items, unread: items.filter((a) => !a.read_at).length });
  });

  router.post("/api/v1/alerts/read", async ({ db, res, req }) => {
    const body = await readJson(req).catch(() => ({}));
    const changed = markAlertsRead(db, { ids: body.ids, all: body.all === true, at: new Date().toISOString() });
    sendJson(res, 200, { ...dataMeta(db), marked: changed });
  });
}

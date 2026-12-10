// Read-only ledger surfaces: the same numbers the desk sees, available to an agent with no UI.
// Every payload carries the database's source, as_of and methodology version.

import { dataMeta } from "../repo.js";
import { booksRead, cohortsRead, ledgerReport } from "../ledger-read.js";
import { intParam, parseQuery, sendJson } from "../http.js";

const STATES = ["open", "closed", "unpriced"];
const HORIZONS = [5, 20];

export function register(router) {
  router.get("/api/v1/ledger", ({ db, res }) => {
    sendJson(res, 200, { ...dataMeta(db), ...ledgerReport(db) });
  });

  router.get("/api/v1/ledger/books", ({ db, res, url }) => {
    const q = parseQuery(url);
    const side = q.side === "long" || q.side === "short" ? q.side : null;
    const limit = intParam(q.limit, 20, { min: 1, max: 100 });
    sendJson(res, 200, { ...dataMeta(db), items: booksRead(db, { side, limit }), limit });
  });

  router.get("/api/v1/ledger/cohorts", ({ db, res, url }) => {
    const q = parseQuery(url);
    const state = STATES.includes(q.state) ? q.state : null;
    const horizon = HORIZONS.includes(Number(q.horizon)) ? Number(q.horizon) : null;
    const limit = intParam(q.limit, 50, { min: 1, max: 200 });
    const offset = intParam(q.offset, 0, { min: 0, max: 10_000 });
    const items = cohortsRead(db, { state, horizon, limit, offset });
    sendJson(res, 200, { ...dataMeta(db), items, limit, offset, count: items.length });
  });
}

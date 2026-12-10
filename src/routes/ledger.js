import { intParam, parseQuery, sendJson } from "../http.js";
import { ledgerBooks, ledgerCohorts, ledgerSummary } from "../ledger-read.js";

export const STATES = ["all", "open", "closed", "unpriced", "superseded"];
export const SIDES = ["long", "short"];

export function register(router) {
  router.get("/api/v1/ledger", ({ db, res }) => {
    sendJson(res, 200, ledgerSummary(db));
  });

  router.get("/api/v1/ledger/books", ({ db, res, url }) => {
    const q = parseQuery(url);
    const side = SIDES.includes(q.side) ? q.side : null;
    const state = STATES.includes(q.state) ? q.state : "all";
    const limit = intParam(q.limit, 100, { min: 1, max: 200 });
    sendJson(res, 200, ledgerBooks(db, { side, state, limit }));
  });

  router.get("/api/v1/ledger/cohorts", ({ db, res, url }) => {
    const q = parseQuery(url);
    const state = STATES.includes(q.state) ? q.state : "all";
    const horizon = [5, 20].includes(Number(q.horizon)) ? Number(q.horizon) : null;
    const limit = intParam(q.limit, 100, { min: 1, max: 200 });
    sendJson(res, 200, ledgerCohorts(db, { state, horizon, limit }));
  });
}

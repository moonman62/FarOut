import { dataMeta } from "../repo.js";
import { filingCounts, listFilings } from "../filings.js";
import { intParam, parseQuery, sendJson } from "../http.js";

export const STATES = ["fetched", "parsed", "rejected", "superseded", "deleted"];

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
      limit,
      offset,
      count: items.length
    });
  });
}

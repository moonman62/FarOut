// The official member list surface: the queue's member picker and an on-demand committee refresh.
// A refresh reuses the stored list when a live transport is unavailable, exactly like a run does.

import { memberRows, searchMembers } from "../repo.js";
import { refreshMembers } from "../members.js";
import { createHouseTransport } from "../house.js";
import { intParam, parseQuery, sendJson, sendError } from "../http.js";

function transportOf(context) {
  if (context.houseTransport) return context.houseTransport;
  try {
    return createHouseTransport();
  } catch {
    return null;
  }
}

export function register(router, { houseTransport = null } = {}) {
  router.get("/api/v1/members", ({ db, res, url }) => {
    const q = parseQuery(url);
    const items = q.q ? searchMembers(db, q.q, intParam(q.limit, 20, { min: 1, max: 50 })) : memberRows(db);
    sendJson(res, 200, { items, count: items.length });
  });

  /** Refresh the official list and its committees now; discovery also refreshes it once a day. */
  router.post("/api/v1/members/refresh", async ({ db, res, houseTransport: injected }) => {
    const transport = injected ?? houseTransport ?? transportOf({});
    if (!transport) {
      return sendError(res, 503, "member_transport_unavailable", "No House transport; run `pnpm contact` first.");
    }
    try {
      const at = new Date().toISOString();
      const members = await refreshMembers(db, transport, at);
      sendJson(res, 200, { refreshed: true, members, at });
    } catch (err) {
      sendError(res, 502, "member_refresh_failed", err.message);
    }
  });
}

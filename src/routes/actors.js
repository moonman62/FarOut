import { listActors, getActor } from "../repo.js";
import { METHODOLOGY_VERSION } from "../config.js";
import { sendJson, sendError, intParam, parseQuery } from "../http.js";

export function register(router) {
  router.get("/api/v1/actors", ({ db, res, url }) => {
    const q = parseQuery(url);
    sendJson(res, 200, {
      items: listActors(db, { kind: q.kind, sort: q.sort, limit: intParam(q.limit, 50, { min: 1, max: 100 }), offset: intParam(q.offset, 0, { min: 0, max: 10_000 }) }),
      demo: true,
      methodology_version: METHODOLOGY_VERSION
    });
  });

  router.get("/api/v1/actors/:id", ({ db, res, params }) => {
    const actor = getActor(db, params.id);
    if (!actor) return sendError(res, 404, "actor_not_found", "No such actor.");
    sendJson(res, 200, { ...actor, demo: true });
  });
}

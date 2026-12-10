import { actorsWithEvidence, dataMeta, getActor } from "../repo.js";
import { posteriorAlpha } from "../scoring.js";
import { sendJson, sendError, intParam, parseQuery } from "../http.js";

export function register(router) {
  router.get("/api/v1/actors", ({ db, res, url }) => {
    const data = dataMeta(db);
    const q = parseQuery(url);
    const items = actorsWithEvidence(db, {
      kind: q.kind, sort: q.sort, limit: intParam(q.limit, 50, { min: 1, max: 100 }),
      offset: intParam(q.offset, 0, { min: 0, max: 10_000 })
    }).map((actor) => withPosterior(actor, data.demo));
    sendJson(res, 200, { ...data, items });
  });

  router.get("/api/v1/actors/:id", ({ db, res, params }) => {
    const actor = getActor(db, params.id);
    if (!actor) return sendError(res, 404, "actor_not_found", "No such actor.");
    const data = dataMeta(db);
    sendJson(res, 200, { ...withPosterior(actor, data.demo), ...data });
  });
}

/** Live actors report the shrunk posterior and how thin the evidence under it is. */
function withPosterior(actor, demo) {
  if (demo) return actor;
  const posterior = posteriorAlpha({ role: actor.role, cohorts: actor.cohort_n, hits: actor.cohort_hits });
  return {
    ...actor,
    posterior_alpha: posterior.alpha,
    alpha_prior: posterior.prior,
    alpha_empirical: posterior.empirical,
    alpha_cohorts: posterior.cohorts,
    alpha_usable: posterior.usable
  };
}

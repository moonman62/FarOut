import {
  actorsWithEvidence, allActorsWithEvidence, dataMeta, getActor, relationshipMix, signalsForIssuer
} from "../repo.js";
import { resolveActorToMember } from "../identity.js";
import { posteriorAlpha } from "../scoring.js";
import { sendJson, sendError, intParam, parseQuery, readJson } from "../http.js";
import { withEvidence } from "./signals.js";

export function register(router) {
  router.get("/api/v1/actors", ({ db, res, url }) => {
    const data = dataMeta(db);
    const q = parseQuery(url);
    const items = actorsWithEvidence(db, {
      kind: q.kind, status: q.status, sort: q.sort, limit: intParam(q.limit, 50, { min: 1, max: 100 }),
      offset: intParam(q.offset, 0, { min: 0, max: 10_000 })
    }).map((actor) => withPosterior(actor, data.demo));
    sendJson(res, 200, { ...data, items });
  });

  router.get("/api/v1/actors/:id", ({ db, res, params }) => {
    const actor = getActor(db, params.id);
    if (!actor) return sendError(res, 404, "actor_not_found", "No such actor.");
    const data = dataMeta(db);
    const now = new Date();
    const actors = new Map(allActorsWithEvidence(db).map((entry) => [entry.id, entry]));
    const today = now.toISOString().slice(0, 10);
    const signals = actor.signals.map((signal) => withEvidence(
      db, signal, actors, now, data.methodology_version,
      signalsForIssuer(db, signal.ticker, { today })
    ));
    sendJson(res, 200, {
      ...data,
      ...withPosterior(actor, data.demo),
      signals,
      relationship_mix: relationshipMix(db, actor.id),
      queue_url: actor.status === "unresolved" ? "#/filings" : null
    });
  });

  /** Promote a queued (unresolved) filer onto an official member and re-evaluate its rows. */
  router.post("/api/v1/actors/:id/resolve", async ({ db, res, req, params }) => {
    let body;
    try { body = await readJson(req); } catch (err) { return sendError(res, err.status ?? 400, "bad_body", err.message); }
    const bioguideId = String(body.bioguide_id ?? "").trim();
    if (!bioguideId) return sendError(res, 400, "bioguide_required", "Body needs a bioguide_id.");
    try {
      const result = resolveActorToMember(db, {
        actorId: params.id, bioguideId, at: new Date().toISOString()
      });
      const actor = getActor(db, result.actorId);
      sendJson(res, 200, {
        ...dataMeta(db), actor, signals_reassigned: result.signals_reassigned, queue_rows: result.queue_rows
      });
    } catch (err) {
      sendError(res, err.status ?? 500, err.code ?? "resolve_failed", err.message);
    }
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

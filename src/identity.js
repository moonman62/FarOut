// Member identity. A printed filer resolves only on an exact official-list match: last name, first
// token, state and district (or chamber for a Senate row). There is no fuzzy fallback. An unmatched
// or ambiguous filer gets one stable unresolved actor and an inbox queue row, and its signals stay
// out of AIX until a human resolves the actor onto the official bioguide identity.

import {
  firstNameToken, normalizeName
} from "./house.js";
import {
  allMemberRows, getActor, identityAlias, identityQueue as queueRows, identityQueueCount,
  identityQueueRow, memberByBioguide, openIdentityQueueForActor, promoteActorToMember,
  signalsForActor, updateSignalFit, upsertActor, upsertIdentityQueue
} from "./repo.js";
import { replayAlertsForSignals } from "./alerts.js";
import { committeeFitFor, deriveStrength } from "./scoring.js";

const REASONS = Object.freeze({ unmatched: "unmatched", ambiguous: "ambiguous", missing: "missing_filer" });

export { queueRows as identityQueue, identityQueueCount, identityQueueRow };

const caseInsensitive = (value) => normalizeName(value);
const slug = (value) => caseInsensitive(value).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const publicMember = (member) => ({
  bioguide_id: member.bioguide_id,
  name: member.name,
  state: member.state,
  district: member.district,
  chamber: member.chamber
});

/**
 * Match one filer against the stored official member list. A House member must agree on the full
 * `STATE`+district key; a Senate row agrees on the state and the chamber.
 *
 * @returns {{status:"resolved", member:object, matches:object[]}
 *         | {status:"ambiguous", member:null, matches:object[]}
 *         | {status:"unmatched", member:null, matches:object[], reason:string}}
 */
export function matchMember(db, filer) {
  const last = caseInsensitive(filer?.last);
  const first = firstNameToken(filer?.first);
  const stateDistrict = String(filer?.state_district ?? "").toUpperCase();
  if (!last || !first) return { status: "unmatched", member: null, matches: [], reason: REASONS.missing };
  if (!stateDistrict) return { status: "unmatched", member: null, matches: [], reason: REASONS.unmatched };

  const chamber = filer?.chamber ?? "House";
  const matches = allMemberRows(db).filter((member) => {
    if (caseInsensitive(member.last_name) !== last) return false;
    if (firstNameToken(member.first_name) !== first) return false;
    if (member.chamber !== chamber) return false;
    if (member.chamber === "House") return String(member.state_district).toUpperCase() === stateDistrict;
    return String(member.state ?? "").toUpperCase() === stateDistrict.slice(0, 2);
  });
  if (matches.length === 1) return { status: "resolved", member: matches[0], matches };
  return {
    status: matches.length ? "ambiguous" : "unmatched",
    member: null,
    matches,
    reason: matches.length ? REASONS.ambiguous : REASONS.unmatched
  };
}

/**
 * The stable placeholder id for a filer. A complete name/state key is readable enough to type into
 * the resolve command; an incomplete one falls back to the document accession so unrelated unknowns
 * do not merge.
 */
export function unresolvedActorId(filer, accession = null) {
  const parts = [filer?.last, filer?.first, filer?.state_district].map(slug).filter(Boolean);
  if (parts.length === 3) return `unresolved:${parts.join(":")}`;
  return `unresolved:${parts.join(":") || "unknown"}:${slug(accession ?? "no-accession")}`;
}

function actorIdentity(member) {
  return {
    id: `bioguide:${member.bioguide_id}`,
    name: member.name,
    role: member.chamber === "Senate" ? "Senator" : "Representative",
    org: member.chamber,
    kind: "politician",
    status: "resolved",
    chamber: member.chamber,
    state: member.state,
    district: member.district,
    bioguideId: member.bioguide_id
  };
}

/** The committee codes an official member row carries, read from its parsed JSON column. */
function committeesOf(member) {
  try {
    return (JSON.parse(member.committees || "[]")).map((entry) => entry.comcode).filter(Boolean).join(",") || null;
  } catch {
    return null;
  }
}

/**
 * Resolve a filer for a stored document. A clean match updates the official member actor; anything
 * else writes one unresolved actor plus the review queue row and returns its id, so the caller can
 * still store every row with an actor. Never trusts a discovery string beyond the filer fields.
 *
 * @returns {{status:"resolved"|"ambiguous"|"unmatched"|"missing_filer", actorId:string, reason?:string}}
 */
export function ensureFilerActor(db, { sourceId, accession, filer, at, note = null }) {
  const match = matchMember(db, filer);
  if (match.status === "resolved") {
    const member = match.member;
    upsertActor(db, {
      ...actorIdentity(member),
      committee: committeesOf(member)
    });
    return { status: "resolved", actorId: `bioguide:${member.bioguide_id}`, member };
  }

  const actorId = unresolvedActorId(filer, accession);
  // A previous manual resolution wins over a still-unmatched list row, so a rerun keeps the member
  // actor instead of reopening the same placeholder.
  const alias = identityAlias(db, actorId);
  if (alias) {
    const member = memberByBioguide(db, alias.bioguide_id);
    if (member) {
      upsertActor(db, { ...actorIdentity(member), committee: committeesOf(member) });
      return { status: "resolved", actorId: alias.actor_id, member };
    }
  }
  const printed = [filer?.name, filer?.last && filer?.first
    ? `(${filer.last}, ${filer.first}${filer.state_district ? ` ${filer.state_district}` : ""})`
    : null].filter(Boolean).join(" ");
  const reason = match.reason ?? REASONS.unmatched;
  const candidates = match.matches.map(publicMember);
  const queueNote = note ?? (reason === REASONS.ambiguous
    ? `${candidates.length} members match ${printed || "the printed filer"}; pick one.`
    : printed ? `No member matches ${printed}.` : "The report printed no usable filer.");

  upsertActor(db, {
    id: actorId,
    name: filer?.name || "Unknown House filer",
    role: "Unresolved",
    org: null,
    kind: "politician",
    status: "unresolved",
    state: filer?.state_district ? String(filer.state_district).slice(0, 2) : null,
    district: filer?.state_district ? String(filer.state_district).slice(2) : null,
    queueReason: reason
  });
  upsertIdentityQueue(db, {
    sourceId, accession, actorId, reason, identityKey: actorId, filer: filer ?? {}, candidates, note: queueNote, at
  });
  return { status: match.status === "ambiguous" ? "ambiguous" : "unmatched", actorId, reason, candidates };
}

/**
 * Promote one queued actor onto an official member and re-evaluate every queued row. Throws a typed
 * error for the two operator mistakes the route reports: unknown actor and already-resolved actor.
 */
export function resolveActorToMember(db, { actorId, bioguideId, at, note = null }) {
  const member = memberByBioguide(db, bioguideId);
  const result = promoteActorToMember(db, { actorId, member, at, note });
  if (!result) throw Object.assign(new Error(`No unresolved actor ${actorId}.`), { status: 404, code: "actor_not_found" });
  if (result.conflict === "actor_resolved") {
    throw Object.assign(new Error(`Actor ${actorId} is already resolved.`), { status: 409, code: "actor_resolved" });
  }
  if (result.conflict === "member_unknown") {
    throw Object.assign(new Error(`No official member ${bioguideId}.`), { status: 404, code: "member_not_found" });
  }
  // The promoted rows were stored while the fit could not be derived. Re-derive it from the live
  // assignments and replay their alert days, so a resolution is not a second silent ingest.
  const reevaluated = reevaluateActorSignals(db, result.actorId);
  if (reevaluated.length) replayAlertsForSignals(db, reevaluated, { at });
  return result;
}

/** Re-derive fit and strength for every band-model row a just-resolved actor holds. */
function reevaluateActorSignals(db, actorId) {
  const actor = getActor(db, actorId);
  if (!actor) return [];
  const rows = signalsForActor(db, actorId).filter((row) => row.strength_model === "band_midpoint");
  for (const row of rows) {
    const fit = committeeFitFor(actor, row.sector ?? null);
    const strength = deriveStrength(row, { committeeFit: fit }).strength;
    updateSignalFit(db, row.id, { committeeFit: fit, strength });
    row.committee_fit = fit;
    row.strength = strength;
  }
  return rows;
}

/** The open rows one actor holds, for a resolution preview. */
export const openQueueForActor = openIdentityQueueForActor;

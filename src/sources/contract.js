// The source contract. A source is a module with a declared trust and eligibility descriptor plus
// discovery, fetch, parse and store behind one interface. Jobs and intake read the descriptor, so
// adding a source never edits a job and scoring never branches on a source id.
//
// A candidate is source-agnostic: a stable `external_id`, a cursor `subject` (a CIK for EDGAR, a
// name or bioguide id elsewhere), an optional `issuer`, and whatever locations the source's own
// `fetch` needs. A backfill candidate may also carry `prior`: the immediately preceding document
// whose retained bytes the store will compare against. The job makes that prior readable (a pruned
// prior is fetched again) or skips the candidate with a reason. The source declares its document
// kind; the intake seam derives the raw extension from it, writes bytes, and dispatches the parser.
// An optional `price(db, context)` hook runs after the parse and before the store for document-only
// tickers it must price from history; the context carries the candidate, parsed document, prices
// transport, run instant and whether the row is calibration evidence.
//
// Descriptor fields:
//   id                  stable kebab-case source id, unique in the registry
//   label               optional short human label for health and the desk (defaults to the id)
//   lens                one of config.LENSES; every allowed kind must share it
//   provenance_floor    0–1 minimum provenance quality of the artifact class
//   lag_kind            filing | disclosure | periodic | snapshot — how lag is produced
//   eligibility_rule    a registered predicate name; scoring asks it, never the source id
//   reliability_discount 0–1 multiplier removed from actor reliability
//   expected_move       positive default expected move when the kind table has no entry
//   cadence             daily | weekly | monthly | manual
//   kinds               non-empty allowlist of config.KINDS this source may emit
//   strength_model      value_role | band_midpoint — how the scorer derives strength
//   half_life           positive base half-life in days, for kinds with no table entry
//   relationship_discount 0–1 posterior-alpha multiplier for a spouse or dependent row
//   band_cap            band_midpoint only: the coarse-band strength ceiling (1–5)
//   band_unknown        band_midpoint only: the strength an unknown band holds (1–5)
//   band_tiers          band_midpoint only: ascending positive value-tier edges
//   ratio_tiers         ratio_tiers only: ascending positive threshold-multiple edges (1–5)
//
// An eligibility rule is an index predicate. A rule may add a stricter `book` predicate, asked
// separately, so a lens can be index-eligible alone while a book slot still needs corroboration.

import { KINDS, LENSES, POSITIONING_BOOK_AIX } from "../config.js";

export const LAG_KINDS = Object.freeze(["filing", "disclosure", "periodic", "snapshot"]);
export const CADENCES = Object.freeze(["daily", "weekly", "monthly", "manual"]);
export const DOCUMENT_EXTENSIONS = Object.freeze({
  xml: "xml",
  pdf: "pdf",
  text: "txt",
  html: "html",
  json: "json",
  binary: "bin"
});

const DESCRIPTOR_FIELDS = Object.freeze([
  "id", "lens", "provenance_floor", "lag_kind", "eligibility_rule",
  "reliability_discount", "expected_move", "cadence", "kinds",
  "strength_model", "half_life", "relationship_discount"
]);

const STRENGTH_MODELS = Object.freeze(["value_role", "band_midpoint", "ratio_tiers"]);
const BAND_FIELDS = Object.freeze(["band_cap", "band_unknown", "band_tiers"]);
const RATIO_FIELDS = Object.freeze(["ratio_tiers"]);

const ID = /^[a-z][a-z0-9-]*$/;
const RULE = /^[a-z][a-z0-9_]*$/;
const ratio = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
const tier = (value) => Number.isInteger(value) && value >= 1 && value <= 5;

const RULES = new Map();

/**
 * Register an eligibility predicate. Scoring looks the rule up by name, never by source id. The
 * optional `book` predicate is the stricter book gate; it defaults to the index predicate.
 */
export function registerEligibilityRule(name, predicate, { book = predicate } = {}) {
  if (typeof name !== "string" || !RULE.test(name)) throw new Error(`Eligibility rule needs a snake_case name, got "${name}".`);
  if (typeof predicate !== "function") throw new Error(`Eligibility rule "${name}" needs a predicate function.`);
  if (typeof book !== "function") throw new Error(`Eligibility rule "${name}" needs a book predicate function.`);
  RULES.set(name, { predicate, book });
  return name;
}

export function eligibilityRuleNames() {
  return [...RULES.keys()];
}

/** Ask one registered rule's index predicate. A missing rule is a bug, not a silent false. */
export function isEligible(rule, signal) {
  const entry = RULES.get(rule);
  if (!entry) throw new Error(`Unknown eligibility rule "${rule}".`);
  return Boolean(entry.predicate(signal));
}

/**
 * Ask one registered rule's book predicate. Index eligibility is not enough for a book slot: the
 * rule may demand corroboration or a high AIX. A rule without a separate gate inherits its index one.
 */
export function isBookEligible(rule, signal) {
  const entry = RULES.get(rule);
  if (!entry) throw new Error(`Unknown eligibility rule "${rule}".`);
  return Boolean(entry.book(signal));
}

registerEligibilityRule("always", () => true);

/**
 * A structural positioning print: index-eligible alone, but a book slot needs a same-direction
 * second lens or a high AIX. `corroborated` and `aix` are derived inputs, never stored by a source.
 */
registerEligibilityRule(
  "corroborated_or_high",
  () => true,
  { book: (signal) => signal.corroborated === true || Number(signal.aix) >= POSITIONING_BOOK_AIX }
);

function fail(field, detail) {
  throw new Error(`Source descriptor field "${field}" ${detail}.`);
}

/**
 * Validate a descriptor and return a frozen copy. Every field is required; a missing or malformed
 * one fails loudly at registration rather than at scoring time.
 */
export function validateDescriptor(descriptor) {
  if (!descriptor || typeof descriptor !== "object") throw new Error("A source needs a descriptor object.");
  for (const field of DESCRIPTOR_FIELDS) {
    if (!(field in descriptor)) fail(field, "is missing");
  }
  if (typeof descriptor.id !== "string" || !ID.test(descriptor.id)) fail("id", "must be kebab-case");
  if ("label" in descriptor && (typeof descriptor.label !== "string" || !descriptor.label.trim())) {
    fail("label", "must be a non-empty string");
  }
  if (!(descriptor.lens in LENSES)) fail("lens", `must be one of ${Object.keys(LENSES).join(", ")}`);
  if (!ratio(descriptor.provenance_floor)) fail("provenance_floor", "must be a number from 0 to 1");
  if (!LAG_KINDS.includes(descriptor.lag_kind)) fail("lag_kind", `must be one of ${LAG_KINDS.join(", ")}`);
  if (typeof descriptor.eligibility_rule !== "string" || !RULES.has(descriptor.eligibility_rule)) {
    fail("eligibility_rule", `must be a registered rule (${eligibilityRuleNames().join(", ")})`);
  }
  if (!ratio(descriptor.reliability_discount)) fail("reliability_discount", "must be a number from 0 to 1");
  if (typeof descriptor.expected_move !== "number" || !(descriptor.expected_move > 0)) {
    fail("expected_move", "must be a positive number");
  }
  if (!STRENGTH_MODELS.includes(descriptor.strength_model)) {
    fail("strength_model", `must be one of ${STRENGTH_MODELS.join(", ")}`);
  }
  if (typeof descriptor.half_life !== "number" || !(descriptor.half_life > 0)) {
    fail("half_life", "must be a positive number of days");
  }
  if (!ratio(descriptor.relationship_discount)) {
    fail("relationship_discount", "must be a number from 0 to 1");
  }
  if (descriptor.strength_model === "band_midpoint") {
    for (const field of BAND_FIELDS) {
      if (!(field in descriptor)) fail(field, "is required for the band strength model");
    }
    if (!tier(descriptor.band_cap)) fail("band_cap", "must be an integer from 1 to 5");
    if (!tier(descriptor.band_unknown)) fail("band_unknown", "must be an integer from 1 to 5");
    if (!Array.isArray(descriptor.band_tiers) || !descriptor.band_tiers.length) {
      fail("band_tiers", "must be a non-empty array of positive edges");
    }
    let previous = 0;
    for (const edge of descriptor.band_tiers) {
      if (typeof edge !== "number" || !(edge > 0) || edge <= previous) {
        fail("band_tiers", "must be positive numbers in ascending order");
      }
      previous = edge;
    }
  }
  if (descriptor.strength_model === "ratio_tiers") {
    for (const field of RATIO_FIELDS) {
      if (!(field in descriptor)) fail(field, "is required for the ratio strength model");
    }
    if (!Array.isArray(descriptor.ratio_tiers) || !descriptor.ratio_tiers.length) {
      fail("ratio_tiers", "must be a non-empty array of positive edges");
    }
    let previous = 0;
    for (const edge of descriptor.ratio_tiers) {
      if (typeof edge !== "number" || !(edge > 0) || edge <= previous) {
        fail("ratio_tiers", "must be positive numbers in ascending order");
      }
      previous = edge;
    }
  }
  if (!CADENCES.includes(descriptor.cadence)) fail("cadence", `must be one of ${CADENCES.join(", ")}`);
  if (!Array.isArray(descriptor.kinds) || !descriptor.kinds.length) fail("kinds", "must be a non-empty array");
  for (const kind of descriptor.kinds) {
    if (!(kind in KINDS)) fail("kinds", `contains unknown kind "${kind}"`);
    if (KINDS[kind].lens !== descriptor.lens) {
      fail("kinds", `contains "${kind}", whose lens ${KINDS[kind].lens} is not "${descriptor.lens}"`);
    }
  }
  const validated = {
    ...descriptor,
    kinds: Object.freeze([...new Set(descriptor.kinds)]),
    band_tiers: Object.freeze([...(descriptor.band_tiers ?? [])])
  };
  if (Array.isArray(descriptor.ratio_tiers)) {
    validated.ratio_tiers = Object.freeze([...descriptor.ratio_tiers]);
  } else {
    delete validated.ratio_tiers;
  }
  return Object.freeze(validated);
}

const REQUIRED_METHODS = ["discover", "fetch", "parse", "store", "documentUrl", "actorKey"];

/** Validate one adapter and return it with a frozen descriptor and derived document extension. */
export function validateSource(source) {
  if (!source || typeof source !== "object") throw new Error("A source must be an object.");
  for (const method of REQUIRED_METHODS) {
    if (typeof source[method] !== "function") throw new Error(`Source "${source.descriptor?.id ?? "?"}" needs a ${method}() function.`);
  }
  if (source.price !== undefined && typeof source.price !== "function") {
    throw new Error(`Source "${source.descriptor?.id ?? "?"}" has a price hook that is not a function.`);
  }
  const descriptor = validateDescriptor(source.descriptor);
  const kind = source.document?.kind;
  if (!(kind in DOCUMENT_EXTENSIONS)) {
    throw new Error(`Source "${descriptor.id}" needs document.kind, one of ${Object.keys(DOCUMENT_EXTENSIONS).join(", ")}.`);
  }
  return Object.freeze({
    ...source,
    descriptor,
    document: Object.freeze({
      kind,
      extension: source.document.extension ?? DOCUMENT_EXTENSIONS[kind]
    })
  });
}

const REGISTRY = new Map();

/** Validate, freeze and register a source. A duplicate id is a loud registration bug. */
export function registerSource(source) {
  const validated = validateSource(source);
  if (REGISTRY.has(validated.descriptor.id)) {
    throw new Error(`Source "${validated.descriptor.id}" is already registered.`);
  }
  REGISTRY.set(validated.descriptor.id, validated);
  return validated;
}

export function getSource(id) {
  return REGISTRY.get(id) ?? null;
}

export function listSources() {
  return [...REGISTRY.values()];
}

/** The descriptor properties a signal carries, so scoring reads the row, not a source id. */
export function sourceFields(descriptor) {
  return {
    source_id: descriptor.id,
    provenance_floor: descriptor.provenance_floor,
    reliability_discount: descriptor.reliability_discount,
    eligibility_rule: descriptor.eligibility_rule,
    expected_move: descriptor.expected_move,
    lag_kind: descriptor.lag_kind,
    strength_model: descriptor.strength_model,
    half_life_days: descriptor.half_life,
    relationship_discount: descriptor.relationship_discount,
    band_cap: descriptor.band_cap ?? null,
    band_unknown: descriptor.band_unknown ?? null,
    band_tiers: descriptor.band_tiers?.length ? JSON.stringify(descriptor.band_tiers) : null,
    ratio_tiers: descriptor.ratio_tiers?.length ? JSON.stringify(descriptor.ratio_tiers) : null
  };
}

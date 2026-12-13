// The FINRA consolidated short-interest source. Discovery is the official publication calendar and
// one publication cursor: a cycle is a candidate only on or after its publication day, and the
// cursor is the last settlement taken. Fetch follows the async bulk job to its signed S3 result;
// the intake seam keeps and hashes the raw bytes. Parse validates the cycle and counts its rows —
// mapping rows to signals belongs to the short-signal ticket.
//
// The cursor subject is the constant `publication`; `external_id` is the settlement date, which is
// the cycle's stable identity. An empty or malformed result throws, so the cursor never advances
// past a cycle nobody could read.

import { FINRA_API_URL, FINRA_RATIO_TIERS } from "../config.js";
import { etDate } from "../market-calendar.js";
import { dueCycles, validateCycleResult } from "../finra.js";
import { upsertInboxRow } from "../repo.js";
import { sourceFields } from "./contract.js";

export const descriptor = {
  id: "finra-short",
  label: "FINRA consolidated short interest",
  lens: "positioning",
  // Official, consolidated and statutory — but seven business days stale by rule.
  provenance_floor: 0.7,
  lag_kind: "periodic",
  eligibility_rule: "corroborated_or_high",
  reliability_discount: 0.3,
  expected_move: 0.07,
  // Semi-monthly in fact; the contract's closest cadence is weekly.
  cadence: "weekly",
  kinds: ["short_interest_surge", "short_interest_drop"],
  // A threshold multiple drives strength: one unit is the 20% change threshold.
  strength_model: "ratio_tiers",
  half_life: 10,
  relationship_discount: 1,
  ratio_tiers: FINRA_RATIO_TIERS
};

const SUBJECT = "publication";
const emptyPlan = () => ({ polled: 0, throttled: false, subjects: [], extra: [] });

/** A cycle candidate. Publication is the observed day; settlement is what the actor plausibly knew. */
function candidate(cycle) {
  return {
    source_id: descriptor.id,
    external_id: cycle.settlement_date,
    subject: SUBJECT,
    form: "SHORT-INTEREST",
    settlement_date: cycle.settlement_date,
    publication_date: cycle.publication_date,
    // The print is available during the publication day in New York; noon UTC keeps the day stable.
    accepted_at: `${cycle.publication_date}T12:00:00.000Z`
  };
}

/**
 * The nightly plan: at most the cycles that are officially due and past the cursor. A fresh cursor
 * takes only the latest due cycle. Without a FINRA-capable transport the plan is empty, so the
 * source coexists with transports that do not know it.
 */
async function nightly({ transport, cursorFor, now }) {
  if (typeof transport?.shortInterest !== "function") return emptyPlan();
  const cursor = cursorFor(SUBJECT)?.last_accession ?? null;
  const candidates = dueCycles(etDate(now), cursor).map(candidate);
  return {
    polled: candidates.length,
    throttled: false,
    subjects: candidates.map((item) => ({ subject: SUBJECT, groups: [{ candidates: [item] }] })),
    extra: []
  };
}

/**
 * The calibration walk is a later ticket; the source is absent from the backfill plan until then.
 */
async function backfill() {
  return emptyPlan();
}

export async function discover(context) {
  return context.mode === "backfill" ? backfill(context) : nightly(context);
}

export async function fetch(transport, item) {
  if (typeof transport?.shortInterest !== "function") {
    throw new Error("FINRA fetch needs a transport with shortInterest().");
  }
  const settlement = item.settlement_date ?? item.external_id;
  return transport.shortInterest({ settlementDate: settlement });
}

export function parse(bytes, item) {
  const row_count = validateCycleResult(bytes, item);
  return {
    ok: true,
    document: {
      rows: [],
      row_count,
      settlement_date: item.settlement_date ?? item.external_id,
      publication_date: item.publication_date ?? null
    }
  };
}

/** Keep the cycle as inbox evidence. No signal rows exist until the short-signal ticket. */
export function store(db, record) {
  const item = record.candidate;
  const { id, provenance_floor } = record.source;
  const settlement = item.settlement_date ?? item.external_id;
  const rowCount = record.parsed.document.row_count;
  upsertInboxRow(db, {
    accession: String(item.external_id),
    cik: null,
    subject: SUBJECT,
    formType: item.form ?? "SHORT-INTEREST",
    filedAt: item.accepted_at ?? null,
    fetchedAt: record.fetchedAt,
    rawPath: record.rawPath ?? null,
    rawSha256: record.rawSha256 ?? null,
    sourceUrl: record.sourceUrl,
    sourceId: id,
    provenanceFloor: provenance_floor
  }, "parsed", {
    note: `Settlement ${settlement} published ${item.publication_date}; ${rowCount} raw row(s); rows are mapped by the short-signal ticket.`,
    periodOfReport: settlement
  });
  return { state: "parsed", rejection: null, row_keys: [] };
}

export function documentUrl() {
  return FINRA_API_URL;
}

export function actorKey() {
  return null;
}

/** The descriptor fields a future row mapper would copy; exported for the shared contract shape. */
export const scoringFields = () => sourceFields(descriptor);

export const finraSource = Object.freeze({
  descriptor,
  document: { kind: "json" },
  discover,
  fetch,
  parse,
  store,
  documentUrl,
  actorKey
});

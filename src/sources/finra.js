// The FINRA consolidated short-interest source. Discovery is the official publication calendar and
// one publication cursor: a cycle is a candidate only on or after its publication day, and the
// cursor is the last settlement taken. Fetch follows the async bulk job to its signed S3 result;
// the intake seam keeps and hashes the raw bytes.
//
// Parse validates the cycle and maps its rows to the universe by the flattened symbol. The prior
// retained cycle is re-read from its own raw bytes, never from the current row's `previous` fields,
// so a print is always a comparison with what was actually published. Only a row past the 20%
// change, 0.5% float and days-to-cover 2 floors becomes a signal; the signal's `informed_at` is the
// settlement and its `observed_at` the publication, so scoring ages the print on publication.
//
// The cursor subject is the constant `publication`; `external_id` is the settlement date, which is
// the cycle's stable identity. An empty or malformed result throws, so the cursor never advances
// past a cycle nobody could read.

import { readFileSync } from "node:fs";
import { AIX2, FINRA_API_URL, FINRA_RATIO_TIERS } from "../config.js";
import { FLOAT_PROXY_LABEL } from "../floats.js";
import { etDate } from "../market-calendar.js";
import { dueCycles, validateCycleResult } from "../finra.js";
import { flattenSymbol, parseCycleRows, shortSignal } from "../short-interest.js";
import { deriveStrength } from "../scoring.js";
import {
  activeUniverse, ingestSignal, issuerFloat, latestClose, priorParsedCycle, upsertInboxRow, upsertIssuerStub
} from "../repo.js";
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
  const rows = parseCycleRows(bytes.toString("utf8"), item);
  return {
    ok: true,
    document: {
      rows,
      row_count,
      settlement_date: item.settlement_date ?? item.external_id,
      publication_date: item.publication_date ?? null
    }
  };
}

/**
 * The universe lookup: an exact uppercase ticker wins, then the flattened form. Exactness matters
 * because flattening is lossy (`A-B` and `AB` both give `AB`) and a flattened symbol must never act
 * as a prefix.
 */
function universeLookup(db) {
  const exact = new Map();
  const flat = new Map();
  for (const entry of activeUniverse(db)) {
    const ticker = String(entry.ticker).toUpperCase();
    exact.set(ticker, entry);
    const key = flattenSymbol(ticker);
    if (key && !flat.has(key)) flat.set(key, entry);
  }
  return { exact, flat };
}

/** The prior cycle's symbol -> current position, re-read from its retained raw bytes. */
function priorPositions(db, sourceId, settlement) {
  const prior = priorParsedCycle(db, sourceId, settlement);
  if (!prior) return { cycle: null, positions: new Map(), error: null };
  try {
    const rows = parseCycleRows(readFileSync(prior.raw_path, "utf8"), { settlement_date: prior.accession });
    const positions = new Map();
    for (const row of rows) if (!positions.has(row.symbol)) positions.set(row.symbol, row.current_short);
    return { cycle: prior.accession, positions, error: null };
  } catch (err) {
    return { cycle: prior.accession, positions: new Map(), error: err.message };
  }
}

const fmt = (value) => Number(value).toLocaleString("en-US");

/** Store the cycle as inbox evidence and one signal per universe row past every floor. */
export function store(db, record) {
  const item = record.candidate;
  const { id, provenance_floor, lens } = record.source;
  const settlement = item.settlement_date ?? item.external_id;
  const publication = item.publication_date ?? etDate(new Date(record.fetchedAt));
  const document = record.parsed.document;
  const accession = String(item.external_id);
  const observedAt = item.accepted_at ?? `${publication}T12:00:00.000Z`;

  const prior = priorPositions(db, id, settlement);
  const universe = universeLookup(db);
  const rowKeys = [];
  const alertDays = new Map();
  const seen = new Set();
  let mapped = 0;
  let emitted = 0;
  let floatUnknown = 0;

  for (const [index, row] of document.rows.entries()) {
    if (seen.has(row.symbol)) continue;
    seen.add(row.symbol);
    const entry = universe.exact.get(row.symbol) ?? universe.flat.get(row.symbol);
    if (!entry) continue;
    mapped += 1;

    const facts = shortSignal(row, prior.positions.get(row.symbol), {
      floatShares: issuerFloat(db, entry.ticker)
    });
    if (!facts) continue;

    upsertIssuerStub(db, { ticker: entry.ticker, name: row.issue_name, cik: entry.cik });
    const close = latestClose(db, entry.ticker, publication);
    const externalId = `${accession}|${row.symbol}`;
    const direction = facts.direction;
    const movement = direction === "bullish" ? "rose" : "fell";
    const cover = facts.days_to_cover_state === "reported"
      ? `days to cover ${row.days_to_cover}`
      : "days to cover N/A (999.99 sentinel / zero ADV)";
    const float = facts.float_known
      ? `${(facts.float_share * 100).toFixed(2)}% of the ${FLOAT_PROXY_LABEL}`
      : "float unavailable, the 0.5% float floor was not evaluated";
    const signal = {
      external_id: externalId,
      row_key: externalId,
      ticker: entry.ticker,
      actor_id: null,
      lens,
      kind: facts.kind,
      direction,
      title: `Short interest ${movement} ${Math.abs(facts.change_pct).toFixed(2)}% for ${entry.ticker}`,
      detail: `Short interest ${movement} from ${fmt(facts.prior_short)} to ${fmt(row.current_short)} shares `
        + `(${facts.change_pct > 0 ? "+" : ""}${facts.change_pct}% against the ${prior.cycle} cycle) for `
        + `${row.issue_name}; ${float}; ${cover}; published ${publication} for settlement ${settlement}.`,
      strength: 1,
      informed_at: settlement,
      observed_at: observedAt,
      publication_date: publication,
      settlement_date: settlement,
      ratio: facts.ratio,
      days_to_cover: row.days_to_cover,
      source_kind: "finra_short_interest",
      source_ref: `SHORT-INTEREST ${accession} ${row.symbol}`,
      source_url: FINRA_API_URL,
      ...sourceFields(record.source),
      provenance_quality: provenance_floor,
      crowding: AIX2.crowdingBase,
      price_at_disclosure: close ?? 0,
      price_usd: close,
      price_fallback: close == null ? 0 : 1,
      excerpt: JSON.stringify({
        symbol: row.symbol,
        current_short: row.current_short,
        previous_short: facts.prior_short,
        change_percent: row.change_pct,
        average_volume: row.average_volume,
        days_to_cover: row.days_to_cover,
        stock_split: row.stock_split,
        revision: row.revision
      }).slice(0, 400),
      accession,
      row_index: index,
      raw_path: record.rawPath ?? null,
      calibration: record.calibration ? 1 : 0,
      calibration_run: record.calibrationRun ?? null,
      ingest_run_id: record.ingestRunId ?? null
    };
    if (!facts.float_known) floatUnknown += 1;
    signal.strength = deriveStrength(signal).strength;
    ingestSignal(db, signal);
    emitted += 1;
    rowKeys.push(externalId);
    alertDays.set(`${entry.ticker}|${publication}`, { ticker: entry.ticker, day: publication });
  }

  const priorNote = prior.error
    ? ` The prior cycle ${prior.cycle} could not be read (${prior.error}); nothing was compared.`
    : prior.cycle
      ? ` Compared with the retained ${prior.cycle} cycle.`
      : " No prior cycle was retained; nothing was compared.";
  upsertInboxRow(db, {
    accession,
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
    note: `Settlement ${settlement} published ${publication}; ${mapped} universe row(s) of `
      + `${document.row_count}, ${emitted} signal(s) past threshold`
      + `${floatUnknown ? `, ${floatUnknown} without a float gate` : ""}.${priorNote}`,
    periodOfReport: settlement
  });
  return { state: "parsed", rejection: null, row_keys: rowKeys, alert_days: [...alertDays.values()] };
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

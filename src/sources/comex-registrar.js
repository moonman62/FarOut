// The COMEX depository stock source, one workbook per metal. The file is a daily snapshot overwritten
// in place, so the day it describes is inside it and the store keys on that, not on the request day.
// Discovery asks once per root per run; a run repeated the same day rewrites the same primary key.
//
// The report carries no open interest, so the registered figure lands as a bare series number and
// cover stays `unavailable` until something else supplies paper interest.

import { COMEX_BASE, COMEX_DELIVERY_PATH, COMEX_STOCK_FILES, FUTURES_RATIO_TIERS } from "../config.js";
import { etDate, previousTradingDay } from "../market-calendar.js";
import { fetchArtifact } from "../comex.js";
import { readXlsSheets } from "../xls.js";
import { parseStockSheets } from "../registrar.js";
import { contractName, CONTRACT_ROOTS, firstNoticeDay } from "../contracts.js";
import {
  advanceSourceCursor, frontContract, ingestSignal, registeredRowBefore, openInterestOn, upsertContractStub,
  upsertInboxRow, upsertRegisteredStock
} from "../repo.js";
import {
  FUTURES_REGISTERED_DRAIN_SESSIONS, coverSignal, drainSignal, withdrawalSignal
} from "../physicals.js";
import { physicalSignal } from "../physical-signal.js";
import { sourceFields } from "./contract.js";

const ROOTS = Object.keys(COMEX_STOCK_FILES);
const emptyPlan = () => ({ polled: 0, throttled: false, subjects: [], extra: [] });
const pathOf = (root) => `${COMEX_DELIVERY_PATH}/${COMEX_STOCK_FILES[root]}`;

export const descriptor = {
  id: "comex-registrar",
  label: "COMEX depository stocks",
  lens: "futures",
  provenance_floor: 0.95,
  lag_kind: "snapshot",
  eligibility_rule: "always",
  reliability_discount: 0.1,
  expected_move: 0.08,
  cadence: "daily",
  kinds: ["registered_cover_low", "registered_withdrawal_surge"],
  strength_model: "ratio_tiers",
  half_life: 10,
  relationship_discount: 1,
  ratio_tiers: FUTURES_RATIO_TIERS
};

/** One root's snapshot for the last completed trading day. */
function candidate(root, day) {
  return {
    source_id: descriptor.id,
    external_id: `${root}|${day}`,
    subject: root,
    form: "COMEX-STOCKS",
    accepted_at: `${day}T22:00:00.000Z`,
    root
  };
}

async function nightly({ cursorFor, now }) {
  const day = previousTradingDay(etDate(now));
  // A snapshot is one day deep: once a root has that day, another run the same day is a no-op.
  const due = ROOTS.filter((root) => (cursorFor(root)?.last_accession ?? "") < day);
  return {
    polled: due.length,
    throttled: false,
    subjects: due.map((root) => ({
      subject: root,
      groups: [{ candidates: [candidate(root, day)] }]
    })),
    extra: []
  };
}

export async function discover(context) {
  return context.mode === "backfill" ? emptyPlan() : nightly(context);
}

export async function fetch(transport, item) {
  const artifact = await (transport?.comexArtifact ?? fetchArtifact)(pathOf(item.root), { now: new Date(item.accepted_at) });
  item.route = artifact.route;
  item.snapshot_date = artifact.snapshotDate;
  return { bytes: artifact.bytes, url: `${COMEX_BASE}${pathOf(item.root)}`, contentType: artifact.contentType };
}

export function parse(bytes, item) {
  if (!bytes?.length) return { ok: false, rejection: { code: "empty_document", message: "The stock workbook was empty." } };
  let sheets;
  try {
    sheets = readXlsSheets(bytes);
  } catch (err) {
    return { ok: false, rejection: { code: "malformed_xls", message: err?.message ?? "The stock workbook could not be read." } };
  }
  return parseStockSheets(sheets, { expected: item.root, day: String(item.external_id).split("|")[1] ?? null });
}

/** The inbox row shape both the stored and the rejected paths start from. */
function rejectionBase(item, record) {
  return {
    accession: String(item.external_id),
    cik: null,
    subject: item.subject,
    formType: item.form ?? "COMEX-STOCKS",
    filedAt: item.accepted_at ?? null,
    fetchedAt: record.fetchedAt,
    rawPath: record.rawPath ?? null,
    rawSha256: record.rawSha256 ?? null,
    sourceUrl: record.sourceUrl,
    sourceId: record.source.id,
    provenanceFloor: record.source.provenance_floor
  };
}

/** Write the day the workbook describes, then derive both kinds from the series. */
export function store(db, record) {
  const item = record.candidate;
  if (!record.parsed?.ok) {
    const why = record.parsed?.rejection ?? { code: "malformed_document", message: "unreadable workbook" };
    upsertInboxRow(db, rejectionBase(item, record), "rejected", { rejectReason: `${why.code}: ${why.message}` });
    // Thrown, not returned: a rejected day must keep its cursor so the next run retries it.
    throw new Error(`The ${item.root} workbook was rejected (${why.code}); the cursor was not moved.`);
  }
  const document = record.parsed.document;
  const day = document.activity_date;
  const route = item.route === "archive" ? `archive, snapshot ${item.snapshot_date}` : "cme direct";
  // A fixed filename can only serve the newest snapshot, which runs a day behind on the archive. The
  // file keeps its own activity date; the request is a note and the next run rewrites the newer day.
  const late = document.matches_expected ? "" : ` (requested ${String(item.external_id).split("|")[1]})`;
  const base = rejectionBase(item, record);

  upsertContractStub(db, {
    ticker: document.contract,
    name: contractName(document.contract),
    root: document.root,
    month: document.contract.slice(2),
    firstNoticeDay: firstNoticeDay(document.contract, { previousTradingDay })
  });
  upsertRegisteredStock(db, document.root, day, document);
  advanceSourceCursor(db, record.source.id, item.subject, {
    externalId: day, accepted_at: item.accepted_at ?? null, at: record.fetchedAt
  });

  // Both kinds read the stack before any delivery has to happen, so both are anticipatory. The stack
  // and its denominator are both metal-wide, so the read hangs off the root's front contract.
  const openInterest = openInterestOn(db, document.root, day);
  const prior = registeredRowBefore(db, document.root, day, FUTURES_REGISTERED_DRAIN_SESSIONS);
  const cover = coverSignal({ registered: document.registered, openInterest });
  const drain = drainSignal(document.registered, prior);
  const strongest = [cover, drain].filter(Boolean).sort((a, b) => b.ratio - a.ratio)[0] ?? null;
  const metal = CONTRACT_ROOTS[document.root];
  const ticker = frontContract(db, document.root, day);
  // The report dates itself; the candidate day is only when we asked.
  const observedAt = `${document.report_date}T22:00:00.000Z`;
  const emitted = [];

  // A root with no listed month has nothing to hang a read on; the series still stores.
  if (strongest && ticker) {
    const legs = [];
    if (cover) legs.push(`cover ${cover.cover.days.toFixed(2)} days`);
    if (drain) legs.push(`registered down ${(drain.change * 100).toFixed(1)}% over ${FUTURES_REGISTERED_DRAIN_SESSIONS} sessions`);
    const paper = openInterest == null ? "cover unavailable" : `${openInterest} open contracts`;
    const signal = physicalSignal({
      source: record.source, facts: strongest, contract: ticker, day,
      observedAt, publication: document.report_date, informedAt: day, anticipatory: 1,
      sourceKind: "comex_registrar", sourceUrl: record.sourceUrl,
      title: `Registered ${metal} cover thin`,
      detail: `${metal}: ${legs.join("; ")}; ${document.registered} registered, ${paper}, `
        + `report of ${day} published ${document.report_date}.`,
      excerpt: { registered: document.registered, withdrawn: document.withdrawn, open_interest: openInterest, prior: prior?.registered ?? null }
    });
    ingestSignal(db, signal);
    emitted.push(signal.external_id);
  }

  const withdrawal = withdrawalSignal(document);
  if (withdrawal && ticker) {
    const signal = physicalSignal({
      source: record.source, facts: withdrawal, contract: ticker, day,
      observedAt, publication: document.report_date, informedAt: day, anticipatory: 1,
      sourceKind: "comex_registrar", sourceUrl: record.sourceUrl,
      title: `Registered ${metal} withdrawn`,
      detail: `${metal}: ${document.withdrawn} withdrawn against ${document.registered} registered `
        + `(${(withdrawal.share * 100).toFixed(1)}%), report of ${day} published ${document.report_date}.`,
      excerpt: { registered: document.registered, withdrawn: document.withdrawn }
    });
    ingestSignal(db, signal);
    emitted.push(signal.external_id);
  }

  upsertInboxRow(db, base, "parsed", {
    note: `${metal} as of ${day}: ${document.registered} registered, ${document.withdrawn} withdrawn, `
      + `${openInterest == null ? "no open interest" : `open interest ${openInterest}`}, `
      + `${emitted.length} signal(s)${ticker ? "" : ", no live contract"}, via ${route}${late}.`,
    periodOfReport: day
  });
  return { state: "parsed", rejection: null, row_keys: emitted, alert_days: ticker ? [{ ticker, day }] : [] };
}

export function documentUrl(item) {
  return `${COMEX_BASE}${pathOf(item?.root ?? ROOTS[0])}`;
}

export function actorKey() {
  return null;
}

export const comexRegistrarSource = Object.freeze({
  descriptor,
  document: { kind: "binary", extension: "xls" },
  discover,
  fetch,
  parse,
  store,
  documentUrl,
  actorKey
});

export { ROOTS as REGISTRAR_ROOTS, pathOf as registrarPathOf };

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
import { rejectFuturesDocument, writeFuturesDocument } from "../futures-write.js";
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
/** Write the day the workbook describes, then derive both kinds from the series. */
export function store(db, record) {
  const item = record.candidate;
  const requested = String(item.external_id).split("|")[1] ?? String(item.external_id);
  if (!record.parsed?.ok) {
    rejectFuturesDocument(db, record, { day: requested });
  }
  const document = record.parsed.document;
  const day = document.activity_date;
  const route = item.route === "archive" ? `archive, snapshot ${item.snapshot_date}` : "cme direct";
  // A fixed filename can only serve the newest snapshot, which runs a day behind on the archive. The
  // file keeps its own activity date; the request is a note and the next run rewrites the newer day.
  const late = document.matches_expected ? "" : ` (requested ${requested})`;

  // Both kinds read the stack before any delivery has to happen, so both are anticipatory. The stack
  // and its denominator are both metal-wide, so the read hangs off the root's front contract.
  const openInterest = openInterestOn(db, document.root, day);
  const prior = registeredRowBefore(db, document.root, day, FUTURES_REGISTERED_DRAIN_SESSIONS);
  const cover = coverSignal({ registered: document.registered, openInterest });
  const drain = drainSignal(document.registered, prior);
  const strongest = [cover, drain].filter(Boolean).sort((a, b) => b.ratio - a.ratio)[0] ?? null;
  const metal = CONTRACT_ROOTS[document.root];
  // The series lands before the read: a root with no stub yet needs its front month written first.
  writeSeries();
  const ticker = frontContract(db, document.root, day);
  const observedAt = `${document.report_date}T22:00:00.000Z`;
  const facts = [];

  // A root with no listed month has nothing to hang a read on; the series still stores.
  if (strongest && ticker) {
    const legs = [];
    if (cover) legs.push(`cover ${cover.cover.days.toFixed(2)} days`);
    if (drain) legs.push(`registered down ${(drain.change * 100).toFixed(1)}% over ${FUTURES_REGISTERED_DRAIN_SESSIONS} sessions`);
    const paper = openInterest == null ? "cover unavailable" : `${openInterest} open contracts`;
    facts.push({
      kind: strongest.kind,
      ratio: strongest.ratio,
      title: `Registered ${metal} cover thin`,
      detail: `${metal}: ${legs.join("; ")}; ${document.registered} registered, ${paper}, `
        + `report of ${day} published ${document.report_date}.`,
      excerpt: { registered: document.registered, withdrawn: document.withdrawn, open_interest: openInterest, prior: prior?.registered ?? null }
    });
  }

  const withdrawal = withdrawalSignal(document);
  if (withdrawal && ticker) {
    facts.push({
      kind: withdrawal.kind,
      ratio: withdrawal.ratio,
      title: `Registered ${metal} withdrawn`,
      detail: `${metal}: ${document.withdrawn} withdrawn against ${document.registered} registered `
        + `(${(withdrawal.share * 100).toFixed(1)}%), report of ${day} published ${document.report_date}.`,
      excerpt: { registered: document.registered, withdrawn: document.withdrawn }
    });
  }

  const note = `${metal} as of ${day}: ${document.registered} registered, ${document.withdrawn} withdrawn, `
    + `${openInterest == null ? "no open interest" : `open interest ${openInterest}`}, `
    + `${facts.length} signal(s)${ticker ? "" : ", no live contract"}, via ${route}${late}.`;

  if (!ticker) {
    // Nothing to hang a read on; the row is still recorded so the day is not lost.
    return writeFuturesDocument(db, record, {
      day, contract: null, facts: [], observedAt, publication: document.report_date,
      sourceKind: "comex_registrar", note
    });
  }

  return writeFuturesDocument(db, record, {
    day, contract: ticker, facts, observedAt, publication: document.report_date,
    sourceKind: "comex_registrar", note
  });

  function writeSeries() {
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
  }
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

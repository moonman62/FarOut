// The COMEX daily delivery notice source. One PDF carries every metal's sections for the exchange
// day; the parser keeps the tracked contracts and names the rest. The series is written before any
// signal derives from it, so a rule change rebuilds rather than refetches.
//
// The cursor subject is the constant `publication` and `external_id` is the business date, so a day
// is fetched once. A day the exchange published with no deliveries is `skipped`, not rejected: the
// absence is the fact. A 404 on a future day is tolerated by the intake seam; a block or an archive
// miss is a retry.
//
// CME 403s this machine by IP, so the transport falls back to the archive and the route that answered
// is recorded on the inbox note. `observed_at` is the report's evening publication, converted once.

import { COMEX_BASE, COMEX_DELIVERY_PATH, COMEX_NOTICE_FILE, FUTURES_RATIO_TIERS } from "../config.js";
import { etDate, nextTradingDay, previousTradingDay } from "../market-calendar.js";
import { fetchArtifact } from "../comex.js";
import { extractPdfText } from "../document-text.js";
import { parseNoticePages } from "../notices.js";
import { contractName, firstNoticeDay } from "../contracts.js";
import {
  contractStub, ingestSignal, noticeSeries, openInterestOn, upsertContractStub, upsertDeliveryNotice, upsertInboxRow
} from "../repo.js";
import { insideDeliveryWindow, queueBuildSignal, unstoppedSignal } from "../physicals.js";
import {
  rejectFuturesDocument, writeEmptyFuturesDocument, writeFuturesDocument, writeFuturesNote
} from "../futures-write.js";
import { sourceFields } from "./contract.js";

const SUBJECT = "publication";
const PATH = `${COMEX_DELIVERY_PATH}/${COMEX_NOTICE_FILE}`;
const MAX_CANDIDATES = 10;
const emptyPlan = () => ({ polled: 0, throttled: false, subjects: [], extra: [] });

export const descriptor = {
  id: "comex-notices",
  label: "COMEX delivery notices",
  lens: "futures",
  // The exchange's own clearing record, but the archive route means it can be a day old.
  provenance_floor: 0.95,
  lag_kind: "snapshot",
  eligibility_rule: "always",
  reliability_discount: 0.1,
  expected_move: 0.09,
  cadence: "daily",
  kinds: ["notice_unstopped", "notice_queue_build"],
  strength_model: "ratio_tiers",
  half_life: 6,
  relationship_discount: 1,
  ratio_tiers: FUTURES_RATIO_TIERS
};

/** One published day. The report is filed that evening; noon UTC keeps the day and the ordering. */
function candidate(day) {
  return {
    source_id: descriptor.id,
    external_id: day,
    subject: SUBJECT,
    form: "COMEX-NOTICES",
    accepted_at: `${day}T22:00:00.000Z`,
    contract_day: day
  };
}

/** From the day after the cursor to the last completed trading day, oldest first, at most ten. */
async function nightly({ cursorFor, now }) {
  const cursor = cursorFor(SUBJECT)?.last_accession ?? null;
  const latest = previousTradingDay(etDate(now));
  // A fresh cursor takes three days, not one: the newest archive snapshot is often a day behind, and
  // a single-day window would leave a hole nothing later fills.
  let day = cursor ? nextTradingDay(cursor) : previousTradingDay(previousTradingDay(latest));
  const days = [];
  while (day <= latest && days.length < MAX_CANDIDATES) {
    days.push(day);
    day = nextTradingDay(day);
  }
  return {
    polled: days.length,
    throttled: false,
    subjects: days.map((value) => ({ subject: SUBJECT, groups: [{ candidates: [candidate(value)] }] })),
    extra: []
  };
}

async function backfill({ cursorFor }) {
  return nightly({ cursorFor, now: new Date() });
}

export async function discover(context) {
  return context.mode === "backfill" ? backfill(context) : nightly(context);
}

export async function fetch(transport, item) {
  const artifact = await (transport?.comexArtifact ?? fetchArtifact)(PATH, { now: new Date(item.accepted_at) });
  // The intake seam mutates nothing, so the route travels on the candidate the store will read.
  item.route = artifact.route;
  item.snapshot_date = artifact.snapshotDate;
  return { bytes: artifact.bytes, url: `${COMEX_BASE}${PATH}`, contentType: artifact.contentType };
}

export async function parse(bytes, item, context = {}) {
  if (!bytes?.length) return { ok: false, rejection: { code: "empty_document", message: "The notice PDF was empty." } };
  let extracted;
  try {
    extracted = await (context.extractText ?? extractPdfText)(bytes, { password: "" });
  } catch (err) {
    return { ok: false, rejection: { code: "malformed_pdf", message: err?.message ?? "The notice PDF could not be read." } };
  }
  return parseNoticePages(extracted.pages);
}

/** Write the tape and one inbox row. Signals are derived later, from these rows. */
export function store(db, record) {
  const item = record.candidate;
  // The fixed filename serves only the newest report, so a requested day can arrive late. The document
  // keeps its own date and the request is only a note; the inbox accession stays the requested day.
  const requested = String(item.external_id);
  const route = item.route === "archive" ? `archive, snapshot ${item.snapshot_date}` : "cme direct";
  if (!record.parsed?.ok) {
    rejectFuturesDocument(db, record, { day: requested });
  }
  const document = record.parsed.document;
  const day = document.business_date;
  const late = day === requested ? "" : ` (requested ${requested})`;
  const routeNote = `${route}${late}`;

  if (document.empty) {
    return writeEmptyFuturesDocument(db, record, { day, note: `no notices published for ${day} (${routeNote}).` });
  }

  // The notice kinds fire only inside the delivery window; outside it the tape is still stored, and the
  // note says how many rows were suppressed so a quiet lens is explained rather than mysterious.
  let suppressed = 0;
  let noNoticeDay = 0;
  const writeSeries = () => {
    for (const row of document.rows) {
      upsertContractStub(db, {
        ticker: row.contract, name: contractName(row.contract), root: row.root, month: row.month,
        firstNoticeDay: firstNoticeDay(row.contract, { previousTradingDay })
      });
      upsertDeliveryNotice(db, row.contract, day, row);
    }
  };

  // One write per contract: a read hangs off the contract it is about.
  const byContract = new Map();
  for (const row of document.rows) {
    const fnd = contractStub(db, row.contract)?.contract_first_notice_day
      ?? firstNoticeDay(row.contract, { previousTradingDay });
    if (!fnd) { noNoticeDay += 1; continue; }
    if (!insideDeliveryWindow(day, fnd)) { suppressed += 1; continue; }

    const openInterest = openInterestOn(db, row.root, day);
    // Queue building is a day-one read: after the first notice day of a contract's life the count is a
    // running total, not a queue being opened.
    const factsList = [unstoppedSignal(row)];
    if (noticeSeries(db, row.contract).length === 1) factsList.push(queueBuildSignal({ notices: row.notices, openInterest }));

    const specs = byContract.get(row.contract) ?? [];
    for (const facts of factsList) {
      if (!facts) continue;
      specs.push({
        kind: facts.kind,
        ratio: facts.ratio,
        informedAt: day,
        publication: day,
        detail: facts.kind === "notice_unstopped"
          ? `${row.contract}: ${facts.unmatched} of ${row.notices} notices unmatched (${(facts.share * 100).toFixed(1)}%), `
            + `${row.stopped} stopped, first notice day ${fnd}.`
          : `${row.contract}: ${row.notices} notices against ${openInterest} open contracts `
            + `(${(facts.share * 100).toFixed(1)}%), first notice day ${fnd}.`,
        excerpt: { notices: row.notices, stopped: row.stopped, open_interest: openInterest, first_notice_day: fnd }
      });
    }
    byContract.set(row.contract, specs);
  }

  const untracked = document.untracked.map((entry) => entry.contract);
  const stopped = document.rows.reduce((sum, row) => sum + row.stopped, 0);
  const issued = document.rows.reduce((sum, row) => sum + row.notices, 0);
  const signalCount = [...byContract.values()].reduce((sum, specs) => sum + specs.length, 0);

  let first = true;
  const results = [];
  for (const [contract, facts] of byContract) {
    results.push(writeFuturesDocument(db, record, {
      day, contract, facts, observedAt: `${day}T22:00:00.000Z`, publication: day, anticipatory: 0,
      sourceKind: "comex_notice",
      onAccept: first ? writeSeries : () => {}
    }));
    first = false;
  }

  const note = `${document.rows.length} tracked contract(s), ${issued} notice(s), ${stopped} stopped, `
    + `${signalCount} signal(s), ${suppressed} row(s) outside the delivery window`
    + `${noNoticeDay ? `, ${noNoticeDay} with no first notice day` : ""}, via ${routeNote}`
    + `${untracked.length ? `; untracked: ${untracked.join("; ")}` : ""}.`;
  writeFuturesNote(db, record, { day, note });

  return {
    state: "parsed",
    rejection: null,
    row_keys: results.flatMap((result) => result.row_keys),
    alert_days: results.flatMap((result) => result.alert_days)
  };
}

export function documentUrl() {
  return `${COMEX_BASE}${PATH}`;
}

export function actorKey() {
  return null;
}

export const comexNoticeSource = Object.freeze({
  descriptor,
  document: { kind: "pdf" },
  discover,
  fetch,
  parse,
  store,
  documentUrl,
  actorKey
});

export { PATH as NOTICE_PATH };

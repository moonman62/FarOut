// The House Clerk PTR source. Discovery is one GET of the current year's index archive per run:
// the XML rows are metadata only (who filed, when, which Document), so only `P` originals by current
// members past the source cursor become candidates. The PDF and its rows are a later ticket;
// this adapter already fetches the document bytes, so the nightly job is never half-wired.
//
// DocIDs are numeric and monotonic only inside a class prefix and a year, and they are the only
// ordering signal the index offers — so the cursor is the last DocID seen, keyed to the year and
// the DocID class as its subject. An empty, truncated or malformed index throws before any cursor
// moves, keeping the night closed.

import { etDate } from "../market-calendar.js";
import { houseDocumentUrl, memberKey, parseHouseIndex } from "../house.js";
import { ensureMembers } from "../members.js";
import { upsertInboxRow } from "../repo.js";
import { readZipEntry } from "../zip.js";
import { registerEligibilityRule } from "./contract.js";

/** Committee fit is required for index eligibility and ledger books; non-fit trades stay in the feed. */
registerEligibilityRule("committee_fit", (signal) => signal.committee_fit === 1 || signal.committee_fit === true);

export const descriptor = {
  id: "house-ptr",
  lens: "insiders",
  // An official, signed filing — but self-reported, range-bounded and meaningless without identity.
  provenance_floor: 0.75,
  lag_kind: "disclosure",
  eligibility_rule: "committee_fit",
  reliability_discount: 0.35,
  expected_move: 0.04,
  cadence: "daily",
  kinds: ["committee_adjacent_buy", "committee_adjacent_sell", "late_disclosure"]
};

const yearOf = (now) => etDate(now).slice(0, 4);

/** A candidate's identity starts at the DocID; a parsed row adds its index to the same prefix. */
export function candidateKey(candidate, rowIndex) {
  return `${candidate.external_id}|${rowIndex}`;
}

function candidate(row, member, year) {
  return {
    source_id: descriptor.id,
    external_id: row.docId,
    // DocIDs are numeric and monotonic only inside a class prefix (`2` electronic, `9` scan), so
    // the cursor subject is the year plus the class, and a class can never hide another.
    subject: `${year}-${row.docId[0]}`,
    doc_id: row.docId,
    year,
    form: "P",
    acceptedAt: row.filingDate ? `${row.filingDate}T00:00:00.000Z` : null,
    filing_date: row.filingDate,
    state_dst: row.stateDst,
    filer: {
      last: row.last,
      first: row.first,
      state: row.stateDst.slice(0, 2) || null,
      district: row.stateDst.slice(2) || null
    },
    member: member
      ? { bioguide_id: member.bioguide_id, name: member.name, state: member.state, district: member.district }
      : null
  };
}

const emptyPlan = () => ({ polled: 0, throttled: false, subjects: [], extra: [] });

/** The calendar year's index filtered to unseen PTR originals by sitting members, in DocID order. */
async function nightly({ db, transport, cursorFor, now }) {
  if (typeof transport?.indexZip !== "function") {
    throw new Error("House discovery needs a transport with indexZip().");
  }
  const year = yearOf(now);

  // The member list is a second request only when the stored snapshot is stale.
  const members = await ensureMembers(db, transport, now);
  const byKey = new Map(members.map((member) => [memberKey({
    lastName: member.last_name, firstName: member.first_name, stateDistrict: member.state_district
  }), member]));

  const { bytes } = readZipEntry(await transport.indexZip(year), ".xml");
  const rows = parseHouseIndex(bytes.toString("utf8"));
  if (!rows.length) throw new Error(`The ${year} House index parsed to zero rows.`);

  const byClass = new Map();
  for (const row of rows) {
    if (row.filingType !== "P") continue;
    const docClass = row.docId[0];
    if (!byClass.has(docClass)) byClass.set(docClass, []);
    byClass.get(docClass).push(row);
  }

  const subjects = [];
  for (const docClass of [...byClass.keys()].sort()) {
    const subject = `${year}-${docClass}`;
    const afterDocId = Number.parseInt(cursorFor(subject)?.last_accession ?? "0", 10) || 0;
    const candidates = byClass.get(docClass)
      .filter((row) => Number(row.docId) > afterDocId)
      .map((row) => {
        const member = byKey.get(memberKey({ lastName: row.last, firstName: row.first, stateDistrict: row.stateDst }));
        return member ? candidate(row, member, year) : null;
      })
      .filter(Boolean)
      .sort((a, b) => Number(a.doc_id) - Number(b.doc_id));
    if (candidates.length) subjects.push({ subject, groups: [{ candidates }] });
  }

  return { polled: subjects.length, throttled: false, subjects, extra: [] };
}

export async function discover(context) {
  // The House backfill is its own ticket; the nightly plan is the only one built here.
  return context.mode === "backfill" ? emptyPlan() : nightly(context);
}

/** The filing year, which a retried row no longer carries: the subject is `{year}-{class}`. */
function documentYear(item) {
  return item.year ?? /^\d{4}/.exec(String(item.subject ?? item.acceptedAt ?? ""))?.[0] ?? null;
}

export async function fetch(transport, item) {
  return transport.fetchDocument(documentYear(item), item.doc_id ?? item.external_id);
}

/**
 * The parser lands in the next ticket. Until then a fetched document is an honest, retryable
 * rejection carrying its reason, never a silent empty report; the raw PDF is already retained.
 */
export function parse(bytes) {
  if (!bytes?.length) {
    return { ok: false, rejection: { code: "empty_document", message: "The PTR PDF response was empty." } };
  }
  return {
    ok: false,
    rejection: {
      code: "parse_pending",
      message: "The House PTR parser lands in ticket 04; the raw PDF is retained for it."
    }
  };
}

export function store(db, record) {
  const item = record.candidate;
  const { id, provenance_floor } = record.source;
  const rejection = record.parsed?.rejection ?? { code: "parse_pending", message: "The House PTR parser lands in ticket 04." };
  upsertInboxRow(db, {
    accession: item.external_id,
    cik: null,
    subject: item.subject,
    formType: item.form,
    filedAt: item.acceptedAt,
    fetchedAt: record.fetchedAt,
    rawPath: record.rawPath,
    rawSha256: record.rawSha256,
    sourceUrl: record.sourceUrl,
    sourceId: id,
    provenanceFloor: provenance_floor
  }, "rejected", { rejectReason: `${rejection.code}: ${rejection.message}` });
  return { state: "rejected", rejection, row_keys: [] };
}

export function documentUrl(item) {
  return houseDocumentUrl(documentYear(item), item.doc_id ?? item.external_id);
}

export function actorKey(actor) {
  return `bioguide:${actor?.bioguide_id ?? actor?.id ?? ""}`;
}

export const houseSource = Object.freeze({
  descriptor,
  document: { kind: "pdf" },
  discover,
  fetch,
  parse,
  store,
  documentUrl,
  actorKey,
  candidateKey
});

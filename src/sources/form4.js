// The SEC EDGAR Form 4 source. It is the first adapter behind the source contract: discovery is a
// bounded submissions poll plus the daily company-index safety net, the document is raw XML, and
// the parser is the existing structural Form 4 validator. Nothing here is known to the jobs.

import { parseCompanyIndex, parseDailyIndexJson, selectIndexFilings } from "../company-index.js";
import { etDate } from "../market-calendar.js";
import { selectNewFilings } from "../discovery.js";
import { backfillPages, selectBackfillFilings } from "../backfill.js";
import { ownerActorId, parseForm4 } from "../form4.js";
import { storeFiling } from "../filings.js";
import { SEC_ARCHIVE_URL } from "../config.js";

const DOCUMENT_BASE = SEC_ARCHIVE_URL.replace(/\/$/, "");
const padCik = (cik) => String(cik ?? "").replace(/\D/g, "").padStart(10, "0").slice(-10);
const digits = (accession) => String(accession).replace(/-/g, "");
const throttled = (status) => status === 403 || status === 429;

export const descriptor = {
  id: "sec-form4",
  label: "EDGAR Form 4",
  lens: "insiders",
  provenance_floor: 1,
  lag_kind: "filing",
  eligibility_rule: "always",
  reliability_discount: 0,
  expected_move: 0.05,
  cadence: "daily",
  kinds: ["open_market_buy", "open_market_sell", "plan_exit", "cluster_buy", "cluster_sell"],
  strength_model: "value_role",
  half_life: 21,
  relationship_discount: 1
};

/** One source-agnostic candidate. The subject is the reporting CIK; no job assumes that. */
function candidate(member, row) {
  return {
    source_id: descriptor.id,
    external_id: row.accession,
    subject: member.cik,
    issuer: { cik: member.cik, ticker: member.ticker, name: member.name ?? member.ticker },
    cik: member.cik,
    accession: row.accession,
    form: row.form,
    accepted_at: row.acceptedAt ?? null,
    report_date: row.reportDate ?? null
  };
}

/**
 * The nightly plan: poll each member's submissions, then the daily company index as a safety net
 * for a submissions miss. A throttle stops discovery after the failing member.
 */
async function nightly({ transport, members, cursorFor, now }) {
  const seen = new Set();
  const subjects = [];
  let stopped = false;

  for (const member of members) {
    try {
      const submissions = await transport.submissions(member.cik);
      const { selected } = selectNewFilings(submissions, { cursor: cursorFor(member.cik), now });
      for (const row of selected) seen.add(row.accession);
      subjects.push({ subject: member.cik, issuer: member, groups: [{ candidates: selected.map((row) => candidate(member, row)) }] });
    } catch (err) {
      subjects.push({
        subject: member.cik,
        issuer: member,
        groups: [],
        error: { message: err.message, throttled: throttled(err.status), cik: member.cik, stage: "issuer" }
      });
      if (throttled(err.status)) { stopped = true; break; }
    }
  }

  const extra = [];
  if (!stopped && typeof transport.companyIndex === "function") {
    try {
      const day = etDate(now);
      const text = await transport.companyIndex(day);
      const rows = text == null
        ? (typeof transport.dailyIndexJson === "function" ? parseDailyIndexJson(await transport.dailyIndexJson(day)) : [])
        : parseCompanyIndex(text);
      const byCik = new Map(members.map((member) => [padCik(member.cik), member]));
      const candidates = [];
      for (const row of selectIndexFilings(rows, { universeCiks: byCik.keys(), exclude: seen })) {
        const member = byCik.get(row.cik);
        if (!member) continue;
        seen.add(row.accession);
        candidates.push(candidate(member, {
          accession: row.accession,
          form: row.form,
          acceptedAt: `${row.filedAt}T23:59:59.000Z`
        }));
      }
      extra.push({ stage: "index", candidates });
    } catch (err) {
      extra.push({ stage: "index", candidates: [], error: { message: err.message, stage: "index" } });
    }
  }

  return { polled: subjects.length, throttled: subjects.some((subject) => subject.error?.throttled), subjects, extra };
}

/** The calibration plan: walk each member's history pages from its resume point, newest first. */
async function backfill({ transport, members, progressFor, window }) {
  const subjects = [];
  let stopped = false;

  for (const member of members) {
    const progress = progressFor(member.cik);
    if (progress?.finished_at) {
      subjects.push({ subject: member.cik, issuer: member, finished: true, groups: [] });
      continue;
    }

    let submissions;
    try {
      submissions = await transport.submissions(member.cik);
    } catch (err) {
      subjects.push({
        subject: member.cik,
        issuer: member,
        groups: [],
        error: { message: err.message, throttled: throttled(err.status), cik: member.cik, stage: "issuer" }
      });
      if (throttled(err.status)) { stopped = true; break; }
      continue;
    }

    const pages = backfillPages(submissions, window);
    const start = Math.min(progress?.pages_done ?? 0, pages.length);
    const groups = [];
    const seen = new Set();
    for (let index = start; index < pages.length; index++) {
      try {
        const body = pages[index].kind === "recent" ? submissions : await transport.submissionsPage(member.cik, pages[index].name);
        const { selected } = selectBackfillFilings(body, { window, seen });
        groups.push({
          pageIndex: index,
          pagesTotal: pages.length,
          candidates: selected.map((row) => candidate(member, row))
        });
      } catch (err) {
        groups.push({ pageIndex: index, pagesTotal: pages.length, candidates: [], error: { message: err.message, stage: "page" } });
        break;
      }
    }
    subjects.push({ subject: member.cik, issuer: member, groups });
  }

  return { polled: subjects.length, throttled: subjects.some((subject) => subject.error?.throttled), subjects, extra: [] };
}

export async function discover(context) {
  return context.mode === "backfill" ? backfill(context) : nightly(context);
}

export async function fetch(transport, candidate_) {
  const document = await transport.fetchAccession(candidate_.cik, candidate_.accession);
  return {
    bytes: Buffer.from(document?.xml ?? "", "utf8"),
    name: document?.name ?? null,
    url: document?.url ?? null
  };
}

export function parse(bytes, item, context = {}) {
  return parseForm4(bytes.toString("utf8"), {
    accession: item.external_id,
    acceptanceAt: item.accepted_at,
    issuerCik: item.issuer?.cik,
    ticker: item.issuer?.ticker,
    rawPath: context.rawPath ?? null,
    sourceUrl: context.sourceUrl ?? null,
    rawDocumentName: context.rawDocumentName ?? null
  });
}

export function store(db, record) {
  const { candidate: item, source, parsed, ...filing } = record;
  return storeFiling(db, {
    accession: item.external_id,
    cik: item.issuer?.cik,
    ticker: item.issuer?.ticker,
    formType: item.form,
    filedAt: item.accepted_at,
    fetchedAt: filing.fetchedAt,
    rawXml: record.bytes.toString("utf8"),
    rawPath: record.rawPath,
    rawSha256: record.rawSha256,
    sourceUrl: record.sourceUrl,
    rawDocumentName: record.rawDocumentName,
    ingestRunId: filing.ingestRunId,
    calibration: filing.calibration,
    calibrationRun: filing.calibrationRun
  }, { parsed, source, actorKey: ownerActorId });
}

export function documentUrl(item) {
  return `${DOCUMENT_BASE}/${Number(padCik(item.issuer?.cik ?? item.cik))}/${digits(item.external_id)}/${item.external_id}.xml`;
}

export function actorKey(owner) {
  return ownerActorId(owner);
}

/** Adapt the historical `{accession}` candidate shape used by the direct intake tests. */
export function candidateFrom(context, row) {
  return {
    source_id: descriptor.id,
    external_id: row.accession,
    subject: context.issuer?.cik ?? null,
    issuer: context.issuer ?? null,
    cik: context.issuer?.cik ?? null,
    accession: row.accession,
    form: row.form,
    accepted_at: row.accepted_at ?? row.acceptedAt ?? null
  };
}

export const form4Source = Object.freeze({
  descriptor,
  document: { kind: "xml" },
  discover,
  fetch,
  parse,
  store,
  documentUrl,
  actorKey,
  candidateFrom
});





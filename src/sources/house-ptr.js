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
import { houseDocumentUrl, normalizeName, parseHouseIndex } from "../house.js";
import { parsePtrPages } from "../house-ptr.js";
import { extractPdfText } from "../document-text.js";
import { ocrPdf } from "../ocr.js";
import { ensurePriceHistory, isTradingDay } from "../prices.js";
import { ensureMembers } from "../members.js";
import { ensureFilerActor, matchMember } from "../identity.js";
import { AIX2, HOUSE_BACKFILL_PAGE_SIZE, HOUSE_BAND_TIERS } from "../config.js";
import { committeeFitFor, deriveStrength, timelinessOf } from "../scoring.js";
import {
  allMemberRows, clearUnpricedDay, houseAmendmentCandidates, inboxRow, ingestSignal, issuerSector,
  memberCommitteeCodes, rawClose, recordUnpricedDay, restoreAccession, setInboxSupersededBy,
  setInboxTicker, settleSignalClose, supersedeAccession, upsertInboxRow, upsertIssuerStub
} from "../repo.js";
import { readZipEntry } from "../zip.js";
import { registerEligibilityRule, sourceFields } from "./contract.js";

/** Committee fit is required for index eligibility and ledger books; non-fit trades stay in the feed. */
registerEligibilityRule("committee_fit", (signal) => signal.committee_fit === 1 || signal.committee_fit === true);

export const descriptor = {
  id: "house-ptr",
  label: "House Clerk PTR",
  lens: "insiders",
  // An official, signed filing — but self-reported, range-bounded and meaningless without identity.
  provenance_floor: 0.75,
  lag_kind: "disclosure",
  eligibility_rule: "committee_fit",
  reliability_discount: 0.35,
  expected_move: 0.04,
  cadence: "daily",
  kinds: ["committee_adjacent_buy", "committee_adjacent_sell", "late_disclosure"],
  // A disclosed amount band is coarse: the midpoint drives strength, capped below filing-exact
  // certainty, and only committee fit can lift it to the top.
  strength_model: "band_midpoint",
  half_life: 14,
  relationship_discount: 0.8,
  band_cap: 4,
  band_unknown: 3,
  band_tiers: HOUSE_BAND_TIERS
};

const yearOf = (now) => etDate(now).slice(0, 4);

/** A candidate's identity starts at the DocID; a parsed row adds its index to the same prefix. */
export function candidateKey(candidate, row_index) {
  return `${candidate.external_id}|${row_index}`;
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
    accepted_at: row.filingDate ? `${row.filingDate}T00:00:00.000Z` : null,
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

/** The one index read: archive entry, XML parse, and a zero-row throw both plans share. */
async function readIndex(transport, year) {
  const { bytes } = readZipEntry(await transport.indexZip(year), ".xml");
  const rows = parseHouseIndex(bytes.toString("utf8"));
  if (!rows.length) throw new Error(`The ${year} House index parsed to zero rows.`);
  return rows;
}

/** The index row as the identity seam reads it. */
function filerOfRow(row) {
  return {
    last: row.last,
    first: row.first,
    state_district: row.stateDst,
    name: [row.first, row.last].filter(Boolean).join(" ")
  };
}

/**
 * Is the printed surname one an official member carries? A delegate row, a nickname or a district
 * that moved can miss the exact match but still deserves a fetch and a review, not a silent drop.
 */
function surnameMatchesMember(db, last) {
  const surname = normalizeName(last);
  return Boolean(surname) && allMemberRows(db).some((member) => normalizeName(member.last_name) === surname);
}

/**
 * Discovery identity: an exact member match keeps the row without review; a plausible surname keeps
 * it and queues the unresolved filer; an unrelated surname is queued but not fetched.
 */
function discoveryIdentity(db, row, at) {
  const filer = filerOfRow(row);
  const match = matchMember(db, filer);
  if (match.status !== "resolved") {
    ensureFilerActor(db, { sourceId: descriptor.id, accession: row.docId, filer, at });
  }
  return {
    member: match.member,
    keep: match.status === "resolved" || surnameMatchesMember(db, row.last)
  };
}

/** The calendar year's index filtered to unseen PTR originals by sitting members, in DocID order. */
async function nightly({ db, transport, cursorFor, now }) {
  if (typeof transport?.indexZip !== "function") {
    throw new Error("House discovery needs a transport with indexZip().");
  }
  const year = yearOf(now);

  // The member list is a second request only when the stored snapshot is stale.
  await ensureMembers(db, transport, now);

  const rows = await readIndex(transport, year);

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
      .flatMap((row) => {
        // The index is the first identity evidence, never the answer: a plausible surname keeps the
        // row reviewable before any PDF lands, and an unrelated one waits unresolved in the queue.
        const identity = discoveryIdentity(db, row, now.toISOString());
        return identity.keep ? [candidate(row, identity.member, year)] : [];
      })
      .sort((a, b) => Number(a.doc_id) - Number(b.doc_id));
    if (candidates.length) subjects.push({ subject, groups: [{ candidates }] });
  }

  return { polled: subjects.length, throttled: false, subjects, extra: [] };
}

export async function discover(context) {
  return context.mode === "backfill" ? backfill(context) : nightly(context);
}

const DAY_MS = 86_400_000;
const dayOf = (instant) => String(instant).slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** Every calendar year the window touches, oldest first. The index is published per year. */
function yearsInWindow(window) {
  const first = Number(dayOf(window.from).slice(0, 4));
  const last = Number(dayOf(window.to).slice(0, 4));
  const years = [];
  for (let year = first; year <= last; year++) years.push(String(year));
  return years;
}

/** Cursor subject per page unit: a year and the DocID class, so a scan class is never hidden. */
const backfillSubject = (year, docClass) => `${year}-${docClass}`;

const PRICE_LEAD_DAYS = 10;
const PRICE_TAIL_DAYS = 40;

/**
 * Prepare the trade-date closes the store reads. A PTR's tickers and dates only exist after the
 * parse, so the history is requested per ticker in explicit chunks around each trade date (ten
 * days before, forty after, capped at the run instant) before the store transaction. A missing bar
 * stays missing: it is recorded as an explicit unpriced expectation, never filled from an older
 * close. Returns errors for the caller's report instead of throwing, like the daily price path.
 */
export async function price(db, { parsed, prices, at }) {
  if (!parsed?.ok || typeof prices?.getDailyBars !== "function") return { errors: [], unpriced: [] };
  const rows = parsed.document.rows.filter((row) => row.ticker && row.trade_date);
  const cap = String(at).slice(0, 10);
  const errors = [];

  const byTicker = new Map();
  for (const row of rows) {
    if (!byTicker.has(row.ticker)) byTicker.set(row.ticker, new Set());
    byTicker.get(row.ticker).add(row.trade_date);
  }
  for (const [ticker, dates] of byTicker) {
    const ordered = [...dates].sort();
    const from = addDays(ordered[0], -PRICE_LEAD_DAYS);
    const tail = addDays(ordered.at(-1), PRICE_TAIL_DAYS);
    const to = tail > cap ? cap : tail;
    try {
      const report = await ensurePriceHistory(db, ticker, { from, to, transport: prices, now: new Date(at) });
      if (!report.ok) {
        errors.push({ ticker, message: `Price history failed for ${report.failed} chunk(s) ${from}..${to}.` });
      }
    } catch (err) {
      errors.push({ ticker, message: err.message });
    }
  }

  const unpriced = [];
  for (const row of rows) {
    const close = rawClose(db, row.ticker, row.trade_date);
    if (close != null && close > 0) {
      // The bar also settles any older unpriced row on the same ticker/day, calibration included.
      settleSignalClose(db, { ticker: row.ticker, d: row.trade_date, close });
      clearUnpricedDay(db, row.ticker, row.trade_date);
      continue;
    }
    const reason = isTradingDay(row.trade_date) ? "absent_bar" : "non_trading_day";
    recordUnpricedDay(db, {
      ticker: row.ticker, d: row.trade_date, reason, recorded_at: at
    });
    unpriced.push({ ticker: row.ticker, d: row.trade_date, reason });
  }
  return { errors, unpriced };
}

/**
 * The calibration plan: walk each index year the window touches, one page at a time per DocID class.
 * The cursor for the walk is the backfill progress table (subject = `{year}-{class}`), so a kill
 * resumes at the unfinished page and a completed class costs no PDF. Rows are the same `P` originals
 * the nightly wants inside the window; a scan or an unresolved filer is a row-level barrier the job
 * counts and steps over. A bad index leaves that year's progress untouched and the other years run.
 */
async function backfill({ db, transport, progressFor, window, now }) {
  if (typeof transport?.indexZip !== "function") {
    throw new Error("House backfill discovery needs a transport with indexZip().");
  }
  // The store re-resolves every printed filer against the official list; the queue needs it too.
  await ensureMembers(db, transport, now);

  const floor = dayOf(window.from);
  const ceiling = dayOf(window.to);
  const subjects = [];

  for (const year of yearsInWindow(window)) {
    let rows;
    try {
      rows = await readIndex(transport, year);
    } catch (err) {
      subjects.push({
        subject: `${year}-index`, groups: [], error: { message: err.message, stage: "index", throttled: false }
      });
      continue;
    }

    const byClass = new Map();
    for (const row of rows) {
      if (row.filingType !== "P") continue;
      if (!row.filingDate || row.filingDate < floor || row.filingDate > ceiling) continue;
      const docClass = row.docId[0];
      if (!byClass.has(docClass)) byClass.set(docClass, []);
      byClass.get(docClass).push(row);
    }

    for (const docClass of [...byClass.keys()].sort()) {
      const subject = backfillSubject(year, docClass);
      const progress = progressFor(subject);
      if (progress?.finished_at) {
        subjects.push({ subject, finished: true, groups: [] });
        continue;
      }
      const ordered = byClass.get(docClass).sort((a, b) => Number(a.docId) - Number(b.docId));
      const pages = [];
      for (let index = 0; index < ordered.length; index += HOUSE_BACKFILL_PAGE_SIZE) {
        pages.push(ordered.slice(index, index + HOUSE_BACKFILL_PAGE_SIZE));
      }
      const start = Math.min(progress?.pages_done ?? 0, pages.length);
      const groups = [];
      for (let pageIndex = start; pageIndex < pages.length; pageIndex++) {
        const candidates = pages[pageIndex].flatMap((row) => {
          const identity = discoveryIdentity(db, row, now.toISOString());
          return identity.keep ? [candidate(row, identity.member, year)] : [];
        });
        groups.push({ pageIndex, pagesTotal: pages.length, candidates });
      }
      subjects.push({ subject, groups });
    }
  }

  return { polled: subjects.length, throttled: false, subjects, extra: [] };
}

/** The filing year, which a retried row no longer carries: the subject is `{year}-{class}`. */
function documentYear(item) {
  return item.year ?? /^\d{4}/.exec(String(item.subject ?? item.accepted_at ?? ""))?.[0] ?? null;
}

export async function fetch(transport, item) {
  return transport.fetchDocument(documentYear(item), item.doc_id ?? item.external_id);
}

const rejection = (code, message) => ({ ok: false, rejection: { code, message } });

/**
 * Extract the PDF through the document-text seam, then parse its rows. The seam is injectable so a
 * test can drive the parser with recorded items without the extractor; deployed, the real legacy
 * pdfjs extractor is used with the empty password the Clerk's electronic forms need.
 */
export async function parse(bytes, item, context = {}) {
  if (!bytes?.length) return rejection("empty_document", "The PTR PDF response was empty.");
  let extracted;
  try {
    extracted = await (context.extractText ?? extractPdfText)(bytes, { password: "" });
  } catch (err) {
    const code = err?.code === "encrypted_pdf" ? "encrypted_pdf" : "malformed_pdf";
    return rejection(code, err?.message ?? "The PTR PDF could not be read.");
  }
  const firstPass = parsePtrPages(extracted.pages, { docId: String(item.external_id) });
  // No text layer at all, or a text layer the rows cannot be found in: look again by OCR either way.
  const scannable = extracted.pages.every((page) => !page.items?.length) || firstPass.rejection?.code === "no_rows";
  if (scannable) {
    const read = context.ocr ?? ocrPdf;
    try {
      const scanned = await read(bytes);
      const result = parsePtrPages(scanned.pages, { docId: String(item.external_id) });
      if (result.ok) {
        for (const row of result.document.rows) row.external_id = candidateKey(item, row.row_index);
        return { ...result, ocr: true, confidence: scanned.confidence };
      }
      return {
        ok: false,
        needsOcr: true,
        rejection: {
          code: "ocr_no_rows",
          message: `OCR read ${scanned.pages.length} page(s) at confidence ${scanned.confidence.toFixed(0)} but found no transaction row.`
        }
      };
    } catch (err) {
      if (err?.code === "ocr_unavailable") {
        return { ok: false, needsOcr: true, rejection: { code: "needs_ocr", message: err.message } };
      }
      return rejection("ocr_failed", err.message);
    }
  }

  const result = firstPass;
  // The source's one row-identity helper, rather than a second format string in the parser.
  if (result.ok) {
    for (const row of result.document.rows) row.external_id = candidateKey(item, row.row_index);
  }
  return result;
}

/**
 * The printed filer is the identity input, always re-resolved against the stored official list —
 * a candidate's `member` is only discovery's earlier guess. A retry keeps the index filer fields
 * so it can still resolve after the candidate loses its member.
 */
function filerOf(item, document) {
  if (document.filer) {
    return { ...document.filer, state_district: document.filer.state_district ?? item.state_dst ?? null };
  }
  if (!item.filer?.last || !item.filer?.first) return null;
  const stateDistrict = item.state_dst
    ?? [item.filer.state, item.filer.district].filter(Boolean).join("");
  return {
    last: item.filer.last,
    first: item.filer.first,
    state_district: stateDistrict || null,
    name: item.filer.name ?? [item.filer.first, item.filer.last].filter(Boolean).join(" ")
  };
}

function companyOf(asset) {
  return asset.replace(/\([^)]*\)/g, "").replace(/\[[A-Z]{1,2}\]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * Supersede the original a FILINGS `Amended` row restates. House PDFs carry no original Filing ID,
 * so candidates are the same filer's earlier rows with the same asset, trade date and direction; the
 * newest document wins and every older one in the chain points at it. The chain is source-scoped.
 */
function applyAmendment(db, { item, document, rows, at, sourceId, actorId }) {
  const candidates = houseAmendmentCandidates(db, {
    sourceId,
    actorId,
    rows,
    excludeAccession: item.external_id
  });
  if (!candidates.length) return null;

  const order = (left, right) => (Date.parse(left.filed_at ?? "") || 0) - (Date.parse(right.filed_at ?? "") || 0)
    || left.accession.localeCompare(right.accession);
  // Only the head of each chain is re-pointed, so an older amendment keeps its own pointer and the
  // chain stays a single acyclic line ending at the newest document.
  const heads = candidates.filter((candidate) => !candidate.superseded_by);
  const winner = [...heads, { accession: item.external_id, filed_at: item.accepted_at ?? null }]
    .sort(order).at(-1);

  let original = null;
  for (const candidate of candidates) original ??= candidate.accession;
  for (const head of heads) {
    if (head.accession === winner.accession) {
      restoreAccession(db, head.accession, sourceId);
      continue;
    }
    supersedeAccession(db, {
      accession: head.accession,
      supersededBy: winner.accession,
      note: `Superseded by PTR/A ${winner.accession} (${document.rows.length} restated row(s)).`,
      at,
      sourceId
    });
  }
  return { original, superseder: winner.accession === item.external_id ? null : winner.accession };
}

/**
 * Store one parsed PTR: its inbox row, then one signal per transaction row. The amendment chain is
 * applied before rows land so an amendment replaces rather than adds. Rejected and needs_ocr
 * documents keep their inbox evidence and no rows.
 */
export function store(db, record) {
  const item = record.candidate;
  const { id, provenance_floor, lens } = record.source;
  const at = record.fetchedAt;
  const parsed = record.parsed;

  const base = {
    accession: item.external_id,
    cik: null,
    subject: item.subject ?? null,
    formType: item.form,
    filedAt: item.accepted_at ?? null,
    fetchedAt: at,
    rawPath: record.rawPath ?? null,
    rawSha256: record.rawSha256 ?? null,
    // The intake seam already resolved the canonical URL, falling back to `documentUrl`.
    sourceUrl: record.sourceUrl,
    sourceId: id,
    provenanceFloor: provenance_floor
  };

  if (!parsed?.ok) {
    const state = parsed?.needsOcr ? "needs_ocr" : "rejected";
    const why = parsed?.rejection ?? { code: "malformed_pdf", message: "The PTR PDF could not be parsed." };
    upsertInboxRow(db, base, state, { rejectReason: `${why.code}: ${why.message}` });
    return { state, rejection: why, row_keys: [] };
  }

  const document = parsed.document;
  // A refetch of a superseded original is not an amendment and must keep its existing pointer;
  // otherwise its rows would silently rejoin the index beside the amendment that replaced them.
  const existing = inboxRow(db, String(item.external_id), id);
  const filer = filerOf(item, document);
  // Every row gets an actor, resolved or not. An unresolved one is queued here and stays out of AIX
  // until an operator promotes it; the printed filer, never `item.member`, decides the match.
  const identity = ensureFilerActor(db, {
    sourceId: id, accession: String(item.external_id), filer, at
  });
  const actorId = identity.actorId;

  // Only rows whose asset resolves to a ticker can enter the issuer index; the rest stay in the
  // raw text and the inbox note.
  const rows = document.rows.filter((row) => {
    if (row.ticker) return true;
    parsed.document.warnings.push({
      code: "row_without_ticker",
      message: `Row ${row.row_index} (${row.asset}) has no ticker and was not indexed.`
    });
    return false;
  });

  const sup = document.amended
    ? applyAmendment(db, { item, document, rows, at, sourceId: id, actorId })
    : null;
  const superseder = document.amended ? sup?.superseder ?? null : existing?.superseded_by ?? null;
  const inboxState = superseder ? "superseded" : "parsed";
  // An OCR row is second-hand text: say so, and how sure the reading was.
  const ocrNote = parsed.ocr ? `Read by OCR at confidence ${Math.round(parsed.confidence ?? 0)}; not the filer's own text.` : "";
  const note = [ocrNote, ...parsed.document.warnings.map((warning) => warning.message)].filter(Boolean).join(" ") || null;

  upsertInboxRow(db, base, inboxState, {
    rejectReason: null,
    note,
    amendmentOf: sup?.original ?? null,
    ocrConfidence: parsed.ocr ? Math.round(parsed.confidence ?? 0) : null
  });
  // This amendment arrived after a newer one and loses the chain.
  if (superseder) setInboxSupersededBy(db, String(item.external_id), superseder, id);

  const filedName = document.filer?.name ?? filer?.name ?? "A House filer";
  const kindOf = new Map([["bullish", "purchase"], ["bearish", "sale"], ["neutral", "acquisition"]]);
  const relationshipOf = new Map([["self", ""], ["spouse", "spouse "], ["dependent", "dependent-child "], ["joint", "joint "]]);

  // The live assignments of the member actor, joined to the issuer's sector at store time. Scoring
  // re-derives this from the live tables, so a committee change is picked up without a re-store.
  const committees = identity.status === "resolved" && identity.member
    ? memberCommitteeCodes(db, identity.member.bioguide_id)
    : [];

  const rowKeys = [];
  const alertDays = new Map();
  for (const row of rows) {
    const company = companyOf(row.asset) || row.ticker;
    const phrase = `${relationshipOf.get(row.relationship) ?? ""}${kindOf.get(row.direction) ?? "transaction"}`;
    const article = /^[aeiou]/i.test(phrase) ? "an" : "a";
    const observedAt = item.accepted_at ?? `${item.filing_date}T00:00:00.000Z`;
    upsertIssuerStub(db, { ticker: row.ticker, name: company, cik: `house-ptr:${row.ticker}` });
    const fit = committeeFitFor({ status: identity.status, committees }, issuerSector(db, row.ticker)) ? 1 : 0;
    const timing = timelinessOf({
      informed_at: row.trade_date,
      notification_date: row.notification_date,
      observed_at: observedAt
    });
    // The trade-date close is the honest entry; without one the row stays unpriced on purpose.
    const close = rawClose(db, row.ticker, row.trade_date);
    const entryClose = close != null && close > 0 ? close : null;
    const signal = {
      external_id: row.external_id,
      row_key: row.external_id,
      ticker: row.ticker,
      actor_id: actorId,
      lens,
      kind: row.kind,
      direction: row.direction,
      title: `${filedName} reports ${article} ${phrase} of ${company}`,
      detail: `${row.amount_text || "amount not printed"}; ${row.relationship} owner; traded ${row.trade_date}; filed ${item.filing_date ?? "unknown"}; FILINGS ${document.filings || "unread"}.`,
      strength: 1,
      informed_at: row.trade_date,
      observed_at: observedAt,
      notification_date: row.notification_date,
      source_kind: "house_stock_act",
      source_ref: `${document.amended ? "PTR/A" : "PTR"} ${item.external_id}`,
      source_url: base.sourceUrl,
      ...sourceFields(record.source),
      source_id: id,
      provenance_floor,
      excerpt: row.raw_text.slice(0, 400),
      provenance_quality: provenance_floor,
      crowding: AIX2.crowdingBase,
      price_at_disclosure: entryClose ?? 0,
      price_usd: entryClose,
      price_fallback: entryClose == null ? 0 : 1,
      superseded_by: superseder,
      withdrawn_at: null,
      accession: String(item.external_id),
      row_index: row.row_index,
      asset: row.asset,
      relationship: row.relationship,
      committee_fit: fit,
      amount_low: row.amount_low,
      amount_high: row.amount_high,
      document_type: document.amended ? "PTR/A" : "PTR",
      plan_flag: 0,
      timeliness: timing.late ? "late" : "on_time",
      raw_path: record.rawPath ?? null,
      calibration: record.calibration ? 1 : 0,
      calibration_run: record.calibrationRun ?? null,
      ingest_run_id: record.ingestRunId ?? null
    };
    signal.strength = deriveStrength(signal, { committeeFit: fit === 1 }).strength;
    ingestSignal(db, signal);
    rowKeys.push(row.external_id);

    // The disclosure failure scores on its own: a separate signal of its own kind, with its own
    // half-life and expected move from the kind table.
    if (timing.beyond45) {
      const lateId = `${row.external_id}|late`;
      ingestSignal(db, {
        ...signal,
        external_id: lateId,
        row_key: lateId,
        kind: "late_disclosure",
        title: `${filedName} filed a late disclosure of ${article} ${phrase} of ${company}`,
        detail: `Filed ${observedAt.slice(0, 10)}, ${timing.days_late} day(s) after the statutory due date ${timing.due_date}; `
          + `the trade was ${row.trade_date}. ${row.amount_text || "amount not printed"}; FILINGS ${document.filings || "unread"}.`,
        timeliness: "late",
        source_ref: `${document.amended ? "PTR/A" : "PTR"} ${item.external_id} (late)`
      });
      rowKeys.push(lateId);
    }
    const day = etDate(new Date(observedAt));
    alertDays.set(`${row.ticker}|${day}`, { ticker: row.ticker, day });
  }

  setInboxTicker(db, String(item.external_id), rows[0]?.ticker ?? null, id);
  return {
    state: inboxState,
    rejection: null,
    row_keys: rowKeys,
    amendment_of: sup?.original ?? null,
    alert_days: [...alertDays.values()]
  };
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
  price,
  store,
  documentUrl,
  actorKey,
  candidateKey
});



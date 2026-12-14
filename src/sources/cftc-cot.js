// The CFTC disaggregated futures-only archive. One source for the paper side of a metal: open interest
// per root, and the three cohort books the report separates (producers and merchants, swap dealers,
// managed money).
//
// The report is weekly and statutory. It is published Friday, as of the preceding Tuesday, so the two
// dates differ by design: the signal observes at the publication and informs at the as-of date. The
// archive is one file per year and its name is the year, so a re-parse stores only weeks newer than what
// a root already holds.
//
// CFTC allows the whole site and serves the zip directly, so this source needs no archive fallback. It
// is on its own host and gets its own pace.

import {
  COI_SURGE_WEEKS, COT_API_URL, COT_BASELINE_YEARS, COT_MARKETS, COT_MIN_OBSERVATIONS, COT_PACE_MS,
  COT_RATIO_TIERS, COT_USER_AGENT
} from "../config.js";
import { etDate } from "../market-calendar.js";
import { nyToUtc } from "../dates.js";
import {
  cotHistory, cotObservation, frontContract, ingestSignal, latestCotReport, openInterestBefore,
  upsertCotObservation, upsertInboxRow, upsertOpenInterest
} from "../repo.js";
import { classifyCohort } from "../cohort-signals.js";
import { physicalSignal } from "../physical-signal.js";
import { parseDisagg } from "../cot.js";
import { readZipEntry } from "../zip.js";

const SUBJECT = "publication";
const TIMEOUT_MS = 60_000;
const DAY_MS = 86_400_000;
const emptyPlan = () => ({ polled: 0, throttled: false, subjects: [], extra: [] });

export const descriptor = {
  id: "cftc-cot",
  label: "CFTC commitments of traders",
  lens: "futures",
  // A statutory census, but three days stale by rule and weekly.
  provenance_floor: 0.95,
  lag_kind: "periodic",
  eligibility_rule: "corroborated_or_high",
  reliability_discount: 0.25,
  expected_move: 0.07,
  cadence: "weekly",
  kinds: ["dealer_net_short_extreme", "managed_money_net_long_extreme", "open_interest_surge"],
  strength_model: "ratio_tiers",
  half_life: 14,
  relationship_discount: 1,
  ratio_tiers: COT_RATIO_TIERS
};

const iso = (day) => new Date(day).toISOString().slice(0, 10);

/** The newest Friday whose report is out by `now`, and the Tuesday it is as of. */
export function dueReport(now = new Date()) {
  const today = new Date(`${etDate(now)}T00:00:00Z`);
  // 15:30 ET is 20:30Z in winter and 19:30Z in summer; 21:00Z is late enough for both.
  const published = now.getUTCHours() >= 21;
  const weekday = today.getUTCDay();
  let back = weekday >= 5 ? weekday - 5 : weekday + 2;
  if (weekday === 5 && !published) back = 7;
  const publication = iso(today.getTime() - back * DAY_MS);
  return { publication, as_of: iso(Date.parse(`${publication}T00:00:00Z`) - 3 * DAY_MS) };
}

async function nightly({ cursorFor, now }) {
  const { publication, as_of } = dueReport(now);
  const cursor = cursorFor(SUBJECT)?.last_accession ?? null;
  if (cursor && cursor >= publication) return emptyPlan();
  return {
    polled: 1,
    throttled: false,
    subjects: [{
      subject: SUBJECT,
      groups: [{ candidates: [{
        source_id: descriptor.id,
        external_id: publication,
        subject: SUBJECT,
        form: "CFTC-COT",
        accepted_at: `${publication}T20:30:00.000Z`,
        as_of
      }] }]
    }],
    extra: []
  };
}

/** Every Friday inside the window, oldest first. The archive is per year, so a week is one candidate. */
async function backfill({ window, now }) {
  const end = window?.to ?? etDate(now);
  let day = window?.from ?? iso(Date.parse(`${end}T00:00:00Z`) - 28 * DAY_MS);
  const subjects = [];
  while (day <= end) {
    const { publication, as_of } = dueReport(new Date(`${day}T22:00:00Z`));
    subjects.push({
      subject: publication,
      groups: [{ candidates: [{
        source_id: descriptor.id, external_id: publication, subject: publication,
        form: "CFTC-COT", accepted_at: `${publication}T20:30:00.000Z`, as_of
      }] }]
    });
    day = iso(Date.parse(`${day}T00:00:00Z`) + 7 * DAY_MS);
  }
  return { polled: subjects.length, throttled: false, subjects, extra: [] };
}

export async function discover(context) {
  return context.mode === "backfill" ? backfill(context) : nightly(context);
}

/** Fetch the year's archive. `transport.cotArchive` lets a test drive it without a network. */
export async function fetch(transport, item) {
  const year = String(item.external_id).slice(0, 4);
  if (typeof transport?.cotArchive === "function") {
    const body = await transport.cotArchive(year);
    return { bytes: body.bytes, url: `${COT_API_URL}/fut_disagg_txt_${year}.zip`, contentType: "application/zip" };
  }
  const url = `${COT_API_URL}/fut_disagg_txt_${year}.zip`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    await new Promise((resolve) => setTimeout(resolve, COT_PACE_MS));
    const response = await globalThis.fetch(url, {
      headers: { "User-Agent": COT_USER_AGENT, Accept: "*/*" }, signal: controller.signal
    });
    if (response.status !== 200) {
      const error = new Error(`CFTC answered ${response.status} for ${url}.`);
      error.status = response.status;
      throw error;
    }
    return { bytes: Buffer.from(await response.arrayBuffer()), url, contentType: response.headers.get("content-type") };
  } finally {
    clearTimeout(timer);
  }
}

/** Unzip the year's text and filter it. Only weeks newer than what each root holds survive. */
export function parse(bytes, item, context = {}) {
  if (!bytes?.length) return { ok: false, rejection: { code: "empty_archive", message: "The archive was empty." } };
  let text;
  try {
    text = readZipEntry(bytes, ".txt").bytes.toString("utf8");
  } catch (err) {
    return { ok: false, rejection: { code: "malformed_archive", message: err.message } };
  }
  const db = context.db ?? null;
  // A replay reads every week it holds, so signals can be regenerated after a rule change.
  const replay = item?.refetch === true;
  return parseDisagg(text, {
    markets: COT_MARKETS,
    latestFor: (root) => (replay || !db ? null : latestCotReport(db, root))
  });
}

/** Store the observation rows and the open-interest series, then one inbox row. */
export function store(db, record) {
  const day = String(record.candidate.external_id);
  const base = {
    accession: day,
    cik: null,
    subject: SUBJECT,
    formType: record.candidate.form ?? "CFTC-COT",
    filedAt: record.candidate.accepted_at ?? null,
    fetchedAt: record.fetchedAt,
    rawPath: record.rawPath ?? null,
    rawSha256: record.rawSha256 ?? null,
    sourceUrl: record.sourceUrl,
    sourceId: record.source.id,
    provenanceFloor: record.source.provenance_floor
  };

  if (!record.parsed?.ok) {
    const why = record.parsed?.rejection ?? { code: "malformed_archive", message: "unreadable archive" };
    upsertInboxRow(db, base, "rejected", { rejectReason: `${why.code}: ${why.message}`, periodOfReport: day });
    throw new Error(`The ${day} COT archive was rejected (${why.code}); the cursor was not moved.`);
  }

  const document = record.parsed.document;
  let observations = 0;
  for (const row of document.rows) {
    for (const [category, side] of Object.entries(row.categories)) {
      upsertCotObservation(db, row.root, row.report_date, category, { ...side, oi: row.oi, units: row.units });
      observations += 1;
    }
    upsertOpenInterest(db, row.root, row.report_date, row.oi);
  }

  // Classify only after the row is stored, so a percentile sees the report it is judging.
  const publication = String(record.candidate.accepted_at ?? day).slice(0, 10);
  const emitted = [];
  let held = 0;
  let homeless = 0;
  for (const row of document.rows) {
    const ticker = frontContract(db, row.root, row.report_date);
    if (!ticker) { homeless += 1; continue; }
    const since = new Date(Date.parse(`${row.report_date}T00:00:00Z`) - COT_BASELINE_YEARS * 365 * 86_400_000).toISOString().slice(0, 10);
    const histories = {
      swap: cotHistory(db, row.root, "swap", { since }),
      m_money: cotHistory(db, row.root, "m_money", { since })
    };
    const priorOi = openInterestBefore(db, row.root, row.report_date, COI_SURGE_WEEKS);
    const { facts, held: heldHere } = classifyCohort({ row, histories, priorOi });
    held += heldHere;
    for (const fact of facts) {
      const signal = physicalSignal({
        source: record.source, facts: fact, contract: ticker, day: row.report_date,
        informedAt: row.report_date, observedAt: nyToUtc(publication, "15:30"), publication,
        anticipatory: 1, sourceKind: "cftc_cot", sourceUrl: record.sourceUrl,
        title: fact.kind === "open_interest_surge"
          ? "Open interest surged"
          : fact.kind === "dealer_net_short_extreme" ? "Swap dealers net short extreme" : "Managed money net long extreme",
        detail: `${row.root}: open interest ${row.oi}, `
          + (fact.kind === "open_interest_surge"
            ? `up ${(fact.surge * 100).toFixed(1)}% over ${COI_SURGE_WEEKS} reports.`
            : `${(fact.share).toFixed(1)}% net share against a ${fact.percentile.toFixed(1)}% three-year 90th percentile.`),
        excerpt: { root: row.root, report_date: row.report_date, oi: row.oi, share: fact.share ?? null, percentile: fact.percentile ?? null }
      });
      ingestSignal(db, signal);
      emitted.push(signal);
    }
  }

  const markets = [...new Set(document.rows.map((row) => row.root))];
  const skippedParts = Object.entries(document.skipped ?? {}).filter(([, count]) => count).map(([why, count]) => `${count} ${why}`);
  const note = `${markets.length} tracked market(s) over ${new Set(document.rows.map((row) => row.report_date)).size} report(s), `
    + `${observations} observation(s), ${emitted.length} signal(s)`
    + `${held ? `, ${held} row(s) held under the ${COT_MIN_OBSERVATIONS}-observation floor` : ""}`
    + `${homeless ? `, ${homeless} row(s) with no live contract` : ""}`
    + `${markets.length ? `: ${markets.join(", ")}` : ""}`
    + `${skippedParts.length ? `; skipped ${skippedParts.join(", ")}` : ""}`
    + `${document.untracked.length ? `; ${document.untracked.length} untracked market(s)` : ""}.`;
  upsertInboxRow(db, base, "parsed", { note, periodOfReport: day });
  return {
    state: "parsed",
    rejection: null,
    row_keys: emitted.map((signal) => signal.external_id),
    alert_days: [...new Set(emitted.map((signal) => signal.ticker))].map((ticker) => ({ ticker, day }))
  };
}

export function documentUrl(item) {
  return `${COT_API_URL}/fut_disagg_txt_${String(item?.external_id ?? "").slice(0, 4)}.zip`;
}

export function actorKey() {
  return null;
}

export const cftcCotSource = Object.freeze({
  descriptor,
  document: { kind: "binary", extension: "zip" },
  discover,
  fetch,
  parse,
  store,
  documentUrl,
  actorKey
});

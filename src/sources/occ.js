// The OCC options source. OCC publishes a completed session's per-underlying call/put volume and
// per-series open interest after the close, keyless, with no bulk per-symbol file: one volume
// request per side plus one series request. The transport paces those three at one request per
// second and caches the raw JSON by symbol and report day, so a rerun spends nothing.
//
// Ticket 04 stops at the parsed aggregate: the store writes an inbox row and one
// `occ_observations` row and emits no signal. Classification against the 20-day median, the
// 500-contract floor and the moneyness skew is ticket 05's job.
//
// A 404 and a malformed or thin body are typed rejections, so one bad symbol never stops the pass.
// Spot comes from the report session's cached close (the price hook may fill it); a missing bar
// degrades to volume-only and never invents a price.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AIX2, OCC_BASE_URL, OCC_BROWSER_USER_AGENT, OCC_CACHE_DIR, OCC_PACE_MS, OCC_RETRIES, OCC_TIMEOUT_MS
} from "../config.js";
import { etDate, previousTradingDay } from "../market-calendar.js";
import { classifyOptions } from "../options-signals.js";
import { fetchDailyPrice } from "../prices.js";
import {
  ingestSignal, occPriorSessions, rawClose, universeByTicker, upsertInboxRow, upsertIssuerStub,
  upsertOccObservation
} from "../repo.js";
import { deriveStrength } from "../scoring.js";
import { sourceFields } from "./contract.js";

export const descriptor = {
  id: "occ-options",
  label: "OCC options positioning",
  lens: "positioning",
  // A keyless, regulated clearing-house print. Structural, but a daily snapshot with no actor.
  provenance_floor: 0.7,
  lag_kind: "snapshot",
  eligibility_rule: "corroborated_or_high",
  reliability_discount: 0.3,
  expected_move: 0.07,
  cadence: "daily",
  kinds: ["unusual_call_volume", "unusual_put_volume", "options_skew_bullish", "options_skew_bearish"],
  // Threshold multiples are the strength, so the descriptor owns the model and its edges.
  strength_model: "ratio_tiers",
  half_life: 8,
  relationship_discount: 1,
  ratio_tiers: [4, 6, 8, 12]
};

const SAFE = /[^0-9A-Za-z._-]/g;
const REPORT_DATE = /^\d{4}-\d{2}-\d{2}$/;
const VOLUME_HEADER = "quantity,underlying,symbol,actype,porc,exchange,actdate";
const VOLUME_ACCOUNT_TYPES = new Set(["C", "F", "M"]);

const pad = (value, width) => String(value).padStart(width, "0");
const rejection = (code, message) => ({ ok: false, rejection: { code, message } });

/** The prior completed session OCC has published; the nightly desk runs after the close. */
export function occReportDay(now) {
  return previousTradingDay(etDate(now));
}

export function occVolumeUrl(symbol, reportDate, side) {
  const query = new URLSearchParams({
    reportDate: reportDate.replaceAll("-", ""),
    format: "csv",
    volumeQueryType: "O",
    symbolType: "O",
    symbol: String(symbol).toUpperCase(),
    reportType: "D",
    accountType: "ALL",
    productKind: "OSTK",
    porc: side
  });
  return `${OCC_BASE_URL}/volume-query?${query}`;
}

export function occSeriesUrl(symbol) {
  const query = new URLSearchParams({ symbolType: "U", symbol: String(symbol).toUpperCase() });
  return `${OCC_BASE_URL}/series-search?${query}`;
}

/** The cache file for one symbol and report day. The day is a directory, the symbol a file. */
export function occCachePath(cacheDir, symbol, reportDate) {
  return join(cacheDir, reportDate, `${String(symbol).toUpperCase().replace(SAFE, "_")}.json`);
}

function readCached(cacheDir, symbol, reportDate) {
  if (!cacheDir) return null;
  try {
    const cached = JSON.parse(readFileSync(occCachePath(cacheDir, symbol, reportDate), "utf8"));
    if (cached?.symbol !== String(symbol).toUpperCase() || cached?.report_date !== reportDate) return null;
    if (typeof cached.volume?.call !== "string" || typeof cached.volume?.put !== "string") return null;
    if (typeof cached.series !== "string") return null;
    return cached;
  } catch {
    return null;
  }
}

function writeCached(cacheDir, report) {
  if (!cacheDir) return;
  const path = occCachePath(cacheDir, report.symbol, report.report_date);
  try {
    mkdirSync(join(cacheDir, report.report_date), { recursive: true });
    writeFileSync(path, `${JSON.stringify(report)}\n`);
  } catch {
    // A cache miss only costs the next run its requests; it is never a reason to drop a good report.
  }
}

/**
 * The keyless OCC transport. One `getSymbolReport` makes up to three paced requests and writes the
 * raw bodies to a JSON cache; an injected fetch, clock and sleep keep the suite offline and instant.
 */
export function createOccTransport({
  fetchImpl = globalThis.fetch,
  userAgent = OCC_BROWSER_USER_AGENT,
  paceMs = OCC_PACE_MS,
  cacheDir = OCC_CACHE_DIR,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  nowMs = () => Date.now(),
  retries = OCC_RETRIES,
  timeoutMs = OCC_TIMEOUT_MS
} = {}) {
  let lastAt = null;

  const wait = async () => {
    const start = nowMs();
    const delay = lastAt == null ? 0 : paceMs - (start - lastAt);
    await sleep(Math.max(0, delay));
    lastAt = nowMs();
  };

  const backoff = (attempt) => sleep(paceMs * 2 ** attempt);

  const request = async (url) => {
    await wait();
    let failure = "fetch_failed";
    for (let attempt = 0; attempt <= retries; attempt++) {
      let res;
      try {
        res = await fetchImpl(url, {
          headers: {
            "User-Agent": userAgent,
            Accept: "text/csv,text/plain,*/*",
            "Accept-Language": "en-US,en;q=0.9"
          },
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (err) {
        failure = err?.message ?? "fetch_failed";
        if (attempt < retries) await backoff(attempt);
        continue;
      }
      if (res.status === 404) return { status: 404, text: "" };
      if (res.status === 429 || res.status >= 500) {
        failure = `http_${res.status}`;
        if (attempt < retries) await backoff(attempt);
        continue;
      }
      if (!res.ok) throw new Error(`OCC returned HTTP ${res.status}.`);
      return { status: 200, text: await res.text() };
    }
    throw new Error(`OCC request failed after ${retries + 1} attempts: ${failure}`);
  };

  return {
    async getSymbolReport(symbol, reportDate) {
      const name = String(symbol).toUpperCase();
      if (!REPORT_DATE.test(reportDate)) throw new Error(`OCC report date must be YYYY-MM-DD, got "${reportDate}".`);

      const cached = readCached(cacheDir, name, reportDate);
      if (cached) return { ok: true, fromCache: true, document: cached };

      const urls = {
        call_volume: occVolumeUrl(name, reportDate, "C"),
        put_volume: occVolumeUrl(name, reportDate, "P"),
        series: occSeriesUrl(name)
      };
      const call = await request(urls.call_volume);
      if (call.status === 404) return { ok: false, status: 404, symbol: name, report_date: reportDate };
      const put = await request(urls.put_volume);
      if (put.status === 404) return { ok: false, status: 404, symbol: name, report_date: reportDate };
      const series = await request(urls.series);
      if (series.status === 404) return { ok: false, status: 404, symbol: name, report_date: reportDate };

      const document = {
        symbol: name,
        report_date: reportDate,
        fetched_at: new Date(nowMs()).toISOString(),
        volume: { call: call.text, put: put.text },
        series: series.text,
        urls
      };
      writeCached(cacheDir, document);
      return { ok: true, fromCache: false, document };
    }
  };
}

/** The source fetch: the cached JSON report as the intake document's bytes. */
export async function fetch(transport, item) {
  if (typeof transport?.getSymbolReport !== "function") {
    throw new Error("OCC fetch needs a transport with getSymbolReport().");
  }
  const result = await transport.getSymbolReport(item.symbol, item.report_date);
  if (!result.ok) {
    return {
      bytes: Buffer.from(JSON.stringify({
        status: result.status ?? 404, symbol: item.symbol, report_date: item.report_date
      })),
      name: `${item.symbol}-${item.report_date}.json`,
      url: occVolumeUrl(item.symbol, item.report_date, "C")
    };
  }
  const document = {
    symbol: result.document.symbol,
    report_date: result.document.report_date,
    fetched_at: result.document.fetched_at,
    volume: result.document.volume,
    series: result.document.series,
    urls: result.document.urls ?? {
      call_volume: occVolumeUrl(item.symbol, item.report_date, "C"),
      put_volume: occVolumeUrl(item.symbol, item.report_date, "P"),
      series: occSeriesUrl(item.symbol)
    }
  };
  return {
    bytes: Buffer.from(JSON.stringify(document)),
    name: `${item.symbol}-${item.report_date}.json`,
    url: document.urls.call_volume
  };
}

/** Validate and total one side's CSV. A header mismatch or a malformed row is the body's failure. */
function parseVolume(body, side, symbol, reportDate) {
  const lines = String(body ?? "").split(/\r?\n/).filter((line) => line.trim() !== "");
  if (!lines.length || lines[0].trim() !== VOLUME_HEADER) {
    return { ok: false, code: "malformed_body", message: `The ${side} volume body has no OCC header.` };
  }
  const [year, month, day] = reportDate.split("-");
  const expectedDate = `${month}/${day}/${year}`;
  const totals = { C: 0, F: 0, M: 0 };
  let rows = 0;
  for (const line of lines.slice(1)) {
    const cells = line.split(",");
    if (cells.length < 7) {
      return { ok: false, code: "malformed_body", message: `Malformed ${side} volume row: ${line}` };
    }
    const [quantity, underlying, printed, accountType, printedSide, exchange, printedDate] = cells;
    const value = Number(quantity);
    if (!Number.isInteger(value) || value < 0) {
      return { ok: false, code: "malformed_body", message: `Non-numeric ${side} quantity: ${quantity}` };
    }
    if (underlying.trim().toUpperCase() !== symbol || printed.trim().toUpperCase() !== symbol) {
      return { ok: false, code: "malformed_body", message: `${side} row names ${printed}, not ${symbol}.` };
    }
    if (printedSide.trim().toUpperCase() !== side) {
      return { ok: false, code: "malformed_body", message: `${side} row carries side ${printedSide}.` };
    }
    if (printedDate.trim() !== expectedDate) {
      return { ok: false, code: "malformed_body", message: `${side} row is dated ${printedDate}, not ${expectedDate}.` };
    }
    if (!VOLUME_ACCOUNT_TYPES.has(accountType.trim().toUpperCase())) {
      return { ok: false, code: "malformed_body", message: `Unknown account type ${accountType}.` };
    }
    if (!exchange.trim()) {
      return { ok: false, code: "malformed_body", message: `A ${side} row lacks its exchange.` };
    }
    totals[accountType.trim().toUpperCase()] += value;
    rows += 1;
  }
  return {
    ok: true,
    total: totals.C + totals.F + totals.M,
    accounts: totals,
    rows
  };
}

/**
 * Parse the per-series text. Columns are tab-separated: `ProductSymbol, <blank>, year, Month, Day,
 * Integer, Dec, C/P, Call OI, Put OI, Position Limit`. A leading digit in ProductSymbol marks an
 * adjusted series; the C/P column may name only one side, in which case the other side holds no OI.
 */
function parseSeries(body, symbol) {
  const lines = String(body ?? "").split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => line.trimStart().startsWith("ProductSymbol"));
  if (headerIndex < 0) {
    return { ok: false, code: "malformed_body", message: "The series body has no OCC header." };
  }
  const series = [];
  for (const line of lines.slice(headerIndex + 1)) {
    if (!line.trim()) continue;
    const cells = line.split("\t").map((cell) => cell.trim());
    if (cells.length < 11) {
      return { ok: false, code: "malformed_body", message: `Malformed series row: ${line.trim()}` };
    }
    const [printed, , year, month, day, integer, decimal, marks, callOi, putOi, limit] = cells;
    // A leading digit marks an adjusted series (`2IBM`); a symbol may itself start with a digit.
    if (printed !== symbol && printed.replace(/^\d/, "") !== symbol) {
      return { ok: false, code: "malformed_body", message: `Series row names ${printed}, not ${symbol}.` };
    }
    if (!/^[CP ]+$/.test(marks) || !/[CP]/.test(marks)) {
      return { ok: false, code: "malformed_body", message: `Series row is not a call/put pair: ${line.trim()}` };
    }
    const numbers = [year, month, day, integer, decimal, callOi, putOi, limit].map(Number);
    if (numbers.some((value) => !Number.isInteger(value))) {
      return { ok: false, code: "malformed_body", message: `Non-numeric series row: ${line.trim()}` };
    }
    const expiry = `${year}-${pad(month, 2)}-${pad(day, 2)}`;
    series.push({
      expiry,
      strike: Number(`${integer}.${pad(decimal, 3)}`),
      call_oi: marks.includes("C") ? Number(callOi) : 0,
      put_oi: marks.includes("P") ? Number(putOi) : 0,
      position_limit: Number(limit)
    });
  }
  return { ok: true, series };
}

/** Parse one cached OCC report into aggregate volume, open interest and the contract list. */
export async function parse(bytes, item) {
  if (!bytes?.length) return rejection("malformed_body", "The OCC report was empty.");
  let report;
  try {
    report = JSON.parse(bytes.toString("utf8"));
  } catch {
    return rejection("malformed_body", "The OCC report is not JSON.");
  }
  if (report?.status === 404) {
    return rejection("not_found", `OCC has no options report for ${item.symbol} on ${item.report_date}.`);
  }
  const symbol = String(item.symbol).toUpperCase();
  if (report?.symbol !== symbol || report?.report_date !== item.report_date) {
    return rejection("malformed_body", "The OCC report names a different symbol or day.");
  }

  const call = parseVolume(report.volume?.call, "C", symbol, item.report_date);
  if (!call.ok) return rejection(call.code, call.message);
  const put = parseVolume(report.volume?.put, "P", symbol, item.report_date);
  if (!put.ok) return rejection(put.code, put.message);
  const contracts = parseSeries(report.series, symbol);
  if (!contracts.ok) return rejection(contracts.code, contracts.message);

  if (call.total + put.total === 0 && contracts.series.length === 0) {
    return rejection("thin_symbol", `OCC has no volume or open interest for ${symbol} on ${item.report_date}.`);
  }

  const callOi = contracts.series.reduce((n, row) => n + row.call_oi, 0);
  const putOi = contracts.series.reduce((n, row) => n + row.put_oi, 0);
  return {
    ok: true,
    document: {
      symbol,
      report_date: item.report_date,
      publication_date: item.publication_date ?? (report.fetched_at ? etDate(new Date(report.fetched_at)) : ""),
      fetched_at: report.fetched_at ?? null,
      call_volume: call.total,
      put_volume: put.total,
      call_volume_accounts: call.accounts,
      put_volume_accounts: put.accounts,
      series_count: contracts.series.length,
      call_open_interest: callOi,
      put_open_interest: putOi,
      series: contracts.series,
      spot: null,
      spot_source: "none",
      urls: report.urls ?? {}
    }
  };
}

/** The parsed series count for the stored row; zero contracts is thin, not malformed. */
function seriesCoverage(parsed) {
  return parsed?.document?.series_count ?? 0;
}

/** Attach the report session's cached close, or degrade to volume-only when no bar exists. */
export async function price(db, { candidate, parsed, prices = null, at }) {
  if (!parsed?.ok) return { errors: [], unpriced: [] };
  const document = parsed.document;
  const close = rawClose(db, document.symbol, document.report_date);
  if (close != null && close > 0) {
    document.spot = close;
    document.spot_source = "cache";
    return { errors: [], unpriced: [] };
  }
  if (typeof prices?.getDailyBars !== "function") {
    document.spot = null;
    document.spot_source = "none";
    return { errors: [], unpriced: [] };
  }
  try {
    await fetchDailyPrice(db, document.symbol, document.report_date, { transport: prices, now: new Date(at) });
    const filled = rawClose(db, document.symbol, document.report_date);
    if (filled != null && filled > 0) {
      document.spot = filled;
      document.spot_source = "close";
    }
  } catch {
    // The volume aggregate is still the print; a price outage is not a lost report.
    document.spot = null;
    document.spot_source = "none";
  }
  return { errors: [], unpriced: [] };
}

const fmt = (value) => Number(value).toLocaleString("en-US");

/** The sentence detail for one classified side, with the skew reason carried on every volume row. */
function signalCopy(document, fact) {
  const publication = document.publication_date ?? null;
  if (fact.side === "SKEW") {
    const pair = fact.direction === "bearish" ? "put" : "call";
    const other = fact.direction === "bearish" ? "call" : "put";
    return {
      title: `${pair === "put" ? "Bearish" : "Bullish"} options skew ${fact.ratio}:1 for ${document.symbol}`,
      detail: `${fmt(fact.put_oi)} put against ${fmt(fact.call_oi)} call open contracts within ±10% of `
        + `spot ${document.spot}, ${fact.ratio}× the ${other} side. Report session ${document.report_date}`
        + `${publication ? `, published ${publication}` : ""}.`
    };
  }
  const side = fact.side === "C" ? "Call" : "Put";
  return {
    title: `Unusual ${side.toLowerCase()} volume ${fact.ratio}× the 20-session median for ${document.symbol}`,
    detail: `${side} volume ${fmt(fact.volume)} contracts was ${fact.ratio}× the 20-session median of `
      + `${fmt(fact.median)}; open interest rose from ${fmt(fact.prior_open_interest)} to ${fmt(fact.open_interest)}. `
      + `Report session ${document.report_date}${publication ? `, published ${publication}` : ""}`
      + `${document.spot ? `; spot ${document.spot}` : ""}. ${fact.skew_note}.`
  };
}

/**
 * Store the aggregate and its inbox evidence, then one signal per side past the volume floors and,
 * when the moneyness coverage and spot carry it, one skew signal. The signal key is the accession
 * and side, so a rerun updates the row instead of adding one. `observed_at` is the publication
 * instant, never the report session; `informed_at` is the session, so lag and age stay separate.
 *
 * A publication date is required: the schema's empty-string default only exists for older rows, and
 * a store with no day would silently age every print from its session.
 */
export function store(db, record) {
  const item = record.candidate;
  const parsed = record.parsed;
  const sourceId = record.source.id;
  const accession = String(item.external_id);
  const base = {
    accession,
    cik: null,
    subject: item.subject ?? null,
    ticker: String(item.symbol).toUpperCase(),
    formType: "OCC",
    filedAt: `${item.report_date}T00:00:00.000Z`,
    fetchedAt: record.fetchedAt,
    rawPath: record.rawPath ?? null,
    rawSha256: record.rawSha256 ?? null,
    sourceUrl: record.sourceUrl ?? null,
    sourceId,
    provenanceFloor: record.source.provenance_floor
  };

  if (!parsed?.ok) {
    const why = parsed?.rejection ?? { code: "malformed_body", message: "The OCC report could not be parsed." };
    upsertInboxRow(db, base, "rejected", { rejectReason: `${why.code}: ${why.message}` });
    return { state: "rejected", rejection: why, row_keys: [] };
  }

  const document = parsed.document;
  const publication = String(item.publication_date ?? document.publication_date ?? "").slice(0, 10);
  if (!publication) throw new Error("The OCC report has no publication date; the store refuses it.");
  document.publication_date = publication;
  // The baseline is read before this report lands, and strictly before its day, so a rerun of the
  // same session compares the same history rather than the row it just wrote.
  const classification = classifyOptions({
    report: document,
    prior: occPriorSessions(db, document.symbol, document.report_date)
  });

  upsertOccObservation(db, {
    symbol: document.symbol,
    report_date: document.report_date,
    publication_date: document.publication_date,
    fetched_at: record.fetchedAt,
    call_volume: document.call_volume,
    put_volume: document.put_volume,
    call_volume_accounts: document.call_volume_accounts,
    put_volume_accounts: document.put_volume_accounts,
    series_count: seriesCoverage(parsed),
    call_open_interest: document.call_open_interest,
    put_open_interest: document.put_open_interest,
    series: document.series,
    spot: document.spot,
    spot_source: document.spot_source,
    raw_path: record.rawPath ?? null,
    raw_sha256: record.rawSha256 ?? null,
    source_id: sourceId,
    ingest_run_id: record.ingestRunId ?? null,
    calibration: record.calibration ?? 0,
    created_at: record.fetchedAt
  });

  const ticker = String(document.symbol).toUpperCase();
  const universe = universeByTicker(db, ticker);
  const sessionAt = `${document.report_date}T00:00:00.000Z`;
  // A candidate accepted on the publication day keeps its real instant; a replay with a stale
  // acceptance still observes the publication, never the later fetch.
  const observedAt = String(item.accepted_at ?? "").startsWith(publication)
    ? item.accepted_at
    : `${publication}T00:00:00.000Z`;
  const alertDay = publication;
  const spot = Number.isFinite(Number(document.spot)) && Number(document.spot) > 0 ? Number(document.spot) : null;
  const fields = sourceFields(record.source);
  const rowKeys = [];
  const alertDays = new Map();
  if (classification.signals.length) {
    upsertIssuerStub(db, { ticker, name: universe?.name ?? ticker, cik: universe?.cik ?? "" });
  }

  classification.signals.forEach((fact, index) => {
    const externalId = `${accession}|${fact.side}`;
    const copy = signalCopy(document, fact);
    const signal = {
      external_id: externalId,
      row_key: externalId,
      ticker,
      actor_id: null,
      lens: record.source.lens,
      kind: fact.kind,
      direction: fact.direction,
      title: copy.title,
      detail: copy.detail,
      strength: 1,
      informed_at: sessionAt,
      observed_at: observedAt,
      publication_date: publication,
      settlement_date: document.report_date,
      ratio: fact.ratio,
      days_to_cover: null,
      source_kind: "occ_options",
      source_ref: `OCC ${accession} ${fact.side}`,
      source_url: record.sourceUrl ?? documentUrl(item),
      ...fields,
      provenance_quality: record.source.provenance_floor,
      crowding: AIX2.crowdingBase,
      price_at_disclosure: spot ?? 0,
      price_usd: spot,
      price_fallback: spot == null ? 0 : 1,
      excerpt: JSON.stringify({
        symbol: document.symbol,
        report_date: document.report_date,
        side: fact.side,
        volume: fact.volume ?? null,
        median: fact.median ?? null,
        open_interest: fact.open_interest ?? null,
        prior_open_interest: fact.prior_open_interest ?? null,
        call_open_interest: fact.call_oi ?? document.call_open_interest,
        put_open_interest: fact.put_oi ?? document.put_open_interest,
        spot,
        skew: classification.skew.available ? (classification.skew.direction ?? "neutral") : "unavailable"
      }),
      accession,
      row_index: index,
      raw_path: record.rawPath ?? null,
      calibration: record.calibration ? 1 : 0,
      calibration_run: record.calibrationRun ?? null,
      ingest_run_id: record.ingestRunId ?? null
    };
    signal.strength = deriveStrength(signal).strength;
    ingestSignal(db, signal);
    rowKeys.push(externalId);
    alertDays.set(`${ticker}|${alertDay}`, { ticker, day: alertDay });
  });

  upsertInboxRow(db, base, "parsed", {
    note: `Report session ${document.report_date} published ${document.publication_date ?? "?"}: `
      + `${classification.signals.length} signal(s). ${classification.note}`,
    periodOfReport: document.report_date
  });
  return { state: "parsed", rejection: null, row_keys: rowKeys, alert_days: [...alertDays.values()] };
}

export function documentUrl(item) {
  return occVolumeUrl(item.symbol, item.report_date, "C");
}

export function actorKey() {
  return null;
}

/**
 * Rebuild an OCC candidate from its inbox row for `pnpm filings:retry`. The accession ends in the
 * report day; the ticker is the row's ticker, so a hyphenated symbol still splits correctly.
 */
export function candidateFrom(context, row) {
  const accession = String(row.accession ?? row.external_id);
  const reportDate = row.report_date ?? accession.slice(-10);
  const symbol = String(context?.issuer?.ticker ?? row.symbol ?? accession.slice(0, -11)).toUpperCase();
  const at = context?.at ?? new Date().toISOString();
  return {
    source_id: descriptor.id,
    external_id: accession,
    subject: symbol,
    symbol,
    report_date: reportDate,
    informed_at: reportDate,
    publication_date: etDate(new Date(at)),
    accepted_at: at
  };
}

/** The nightly plan. Options have no free history, so the backfill is a no-op by design. */
export async function discover({ members, now, mode = "nightly" }) {
  if (mode === "backfill") return { polled: 0, throttled: false, subjects: [], extra: [] };
  const reportDate = occReportDay(now);
  const publicationDate = etDate(now);
  const acceptedAt = now.toISOString();
  const subjects = (members ?? []).map((member) => ({
    subject: member.ticker,
    issuer: { cik: member.cik ?? null, ticker: member.ticker, name: member.name ?? member.ticker },
    groups: [{
      pageIndex: 0,
      pagesTotal: 1,
      candidates: [{
        source_id: descriptor.id,
        external_id: `${member.ticker}-${reportDate}`,
        subject: member.ticker,
        symbol: member.ticker,
        report_date: reportDate,
        informed_at: reportDate,
        publication_date: publicationDate,
        accepted_at: acceptedAt
      }]
    }]
  }));
  return { polled: subjects.length, throttled: false, subjects, extra: [] };
}

export const occSource = Object.freeze({
  descriptor,
  document: { kind: "json" },
  discover,
  fetch,
  parse,
  price,
  store,
  documentUrl,
  actorKey,
  candidateFrom
});

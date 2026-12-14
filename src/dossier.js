// Dossier and agent-brief assembly. All text here is sourced or explicitly hedged.

import { APP_NAME, AIX2, METHODOLOGY_VERSION } from "./config.js";
import {
  actorsBelowCohortFloor, allActorsWithEvidence, countUnpricedDays, dataMeta, isWatched,
  latestRunForTicker, listNotes, priceHistory, getIssuer, signalsForIssuer,
  cotHistory, cotObservation, noticeSeries, registeredSeries, openInterestOn
} from "./repo.js";
import { scoreSignal, scoreIssuer, round } from "./scoring.js";
import { coverText, ratioText } from "../public/ui.js";
import { registeredCover } from "./physicals.js";
import { classifyCohort } from "./cohort-signals.js";
import { netShare } from "./cohort.js";
import { COT_BASELINE_YEARS } from "./config.js";

const byWeight = (a, b) => b.evidence.weight - a.evidence.weight;

function enrich(signal, actorById, issuer, now, { version, peers }) {
  const actor = signal.actor_id ? actorById.get(signal.actor_id) : null;
  const scored = scoreSignal(
    signal, actor, now, issuer.price_now ?? issuer.price,
    { version, peers, sector: issuer.sector }
  );
  return {
    ...signal,
    // A dossier cites the fit derived from live assignments, never the store-time snapshot.
    committee_fit: scored.components.committee_fit ?? signal.committee_fit,
    in_index: scored.inIndex,
    priced: scored.priced,
    components: scored.components,
    reasons: scored.reasons,
    methodology_version: version,
    evidence: {
      quality: round(scored.quality, 3),
      recency: round(scored.recency, 3),
      weight: round(scored.weight, 3),
      age_days: Math.round(scored.ageDays),
      lag_days: Math.round(scored.lagDays),
      realized: round(scored.realized, 4),
      edge_remaining: round(scored.edgeRemaining, 3),
      in_index: scored.inIndex,
      eligible: scored.eligible
    },
    actor_reliability: actor ? actor.alpha : null
  };
}

/**
 * The physical facts behind a contract. Series run oldest first so a table reads like a tape; the
 * cover carries its own state because the reports do not supply paper interest.
 */
function contractFacts(db, issuer, now) {
  const openInterest = openInterestOn(db, issuer.contract_root, now.toISOString().slice(0, 10));
  const series = registeredSeries(db, issuer.contract_root, { days: 30 });
  const latest = series[0] ?? null;
  const cover = latest ? registeredCover(latest.registered, openInterest) : { days: null, state: "unavailable" };
  return {
    root: issuer.contract_root,
    month: issuer.contract_month,
    first_notice_day: issuer.contract_first_notice_day ?? null,
    registered: latest?.registered ?? null,
    withdrawn: latest?.withdrawn ?? null,
    open_interest: openInterest,
    cover_days: cover.days,
    cover_state: cover.state,
    series: [...series].reverse(),
    notices: [...noticeSeries(db, issuer.ticker, { days: 30 })].reverse()
  };
}

export function buildDossier(db, ticker, now = new Date()) {
  const issuer = getIssuer(db, ticker);
  if (!issuer) return null;
  const meta = dataMeta(db);
  const version = meta.methodology_version;

  const actors = allActorsWithEvidence(db);
  const actorById = new Map(actors.map((a) => [a.id, a]));
  // A briefing cites the mode's own rows: a stray row from the other database mode never leaks
  // into a score, a fact or a provenance link.
  const all = signalsForIssuer(db, issuer.ticker, { currentOnly: false, today: now.toISOString().slice(0, 10) });
  const signalsOfMode = all.filter((s) => s.source === meta.source);
  const foreign = all.length - signalsOfMode.length;
  const calibrationRows = signalsOfMode.filter((s) => s.calibration).length;
  const raw = signalsOfMode.filter((s) => !s.superseded_by && !s.withdrawn_at);
  const excluded = signalsOfMode.length - raw.length;
  const superseded = signalsOfMode.filter((s) => s.superseded_by).length;
  const withdrawn = signalsOfMode.filter((s) => s.withdrawn_at).length;
  const signals = raw.map((s) => enrich(s, actorById, issuer, now, { version, peers: raw }));
  const score = scoreIssuer(issuer, raw, now, issuer.price_now ?? issuer.price, actorById, { version });
  score.methodology_version = version;

  const counters = signals.filter((s) => s.direction !== score.direction && s.direction !== "neutral").slice(0, 4);
  const notes = listNotes(db, issuer.ticker);
  const history = priceHistory(db, issuer.ticker, 40);
  const evidenceRun = meta.demo ? null : latestRunForTicker(db, issuer.ticker);
  const liveShape = meta.demo
    ? {}
    : {
        unpricedDays: countUnpricedDays(db, issuer.ticker),
        belowFloor: actorsBelowCohortFloor(db, issuer.ticker, AIX2.alphaUsableCohorts)
      };
  const contract = issuer.subject_class === "contract" ? contractFacts(db, issuer, now) : null;

  const brief = buildBrief({
    db, issuer, score, signals, counters, notes, now, meta, excluded, superseded, withdrawn,
    foreign, ingestRun: evidenceRun, calibrationRows, contract, ...liveShape
  });

  return {
    ...issuer,
    ...meta,
    watched: isWatched(db, issuer.ticker),
    score,
    signals,
    counters,
    notes,
    price_history: history,
    lens_counts: {
      insiders: signals.filter((s) => s.lens === "insiders").length,
      disclosures: signals.filter((s) => s.lens === "disclosures").length,
      positioning: signals.filter((s) => s.lens === "positioning").length,
      futures: signals.filter((s) => s.lens === "futures").length
    },
    contract,
    median_lag_days: median(signals.map((s) => s.evidence.lag_days)),
    primary_sources: signals.filter((s) => s.provenance_quality >= 0.85).length,
    positioning: signals.filter((s) => s.lens === "positioning").map((s) => positioningEvidence(s)),
    brief,
    methodology_version: version
  };
}

export function buildBrief({ issuer, score, signals, counters, now, meta = { demo: true, as_of: null, methodology_version: METHODOLOGY_VERSION }, excluded = 0, superseded = 0, withdrawn = 0, foreign = 0, unpricedDays = 0, belowFloor = 0, calibrationRows = 0, ingestRun = null, contract = null }) {
  const ranked = [...signals].sort(byWeight).slice(0, 6);
  const facts = ranked.map((s) => {
    const who = s.actor?.name ?? "Market signal";
    const observed = s.observed_at;
    // The descriptor's band model, not a source id, says the evidence is congressional.
    const congressional = s.strength_model === "band_midpoint"
      ? ` ${bandText(s)}; ${s.relationship ?? "self"} owner; ${s.committee_fit ? "committee fit" : "non-fit"}.`
      : "";
    const positioning = s.lens === "positioning" ? ` ${positioningText(s)}.` : "";
    return `${observed}: ${who} — ${s.title}. ${s.excerpt} (source: ${s.source_ref}, quality ${s.provenance_quality.toFixed(2)}, lag ${s.evidence.lag_days}d).${congressional}${positioning}`;
  });

  const unknowns = [];
  // A contract has no actor, no float and no price. Say so instead of citing empty equity fields.
  if (contract) {
    facts.push(`Delivery month ${contract.root} ${contract.month}; first notice day ${contract.first_notice_day ?? "unknown"}.`);
    if (contract.registered != null) {
      const cover = contract.cover_state === "reported" ? `cover ${Number(contract.cover_days).toFixed(2)} days` : "cover unavailable";
      facts.push(`${contract.registered} registered, ${contract.withdrawn ?? 0} withdrawn, ${cover}.`);
    }
    unknowns.push("A contract carries no actor identity, no float and no price series; the read is physical only.");
    if (contract.cover_state !== "reported") unknowns.push("Paper interest is unavailable, so cover and queue building cannot be evaluated.");
    if (!contract.first_notice_day) unknowns.push("No first notice day on record, so no notice signal can fire.");
    unknowns.push("No book slot: futures prints are index-only until a paper-interest source and a second lens exist.");
  }
  for (const lens of ["insiders", "disclosures", "positioning"]) {
    if (!signals.some((s) => s.lens === lens)) unknowns.push(`No ${lens} evidence in the window; the read is one-sided by construction.`);
  }
  const stale = signals.filter((s) => !s.evidence.eligible).length;
  if (stale) unknowns.push(`${stale} older signal(s) sit beyond three half-lives and are excluded from the index.`);
  const unpriced = signals.filter((s) => s.components?.priced === false).length;
  if (unpriced) unknowns.push(`${unpriced} signal(s) have no usable entry price and stay out of AIX until priced.`);
  // A priced non-fit row is not unpriced; it is held by the committee gate and named as such.
  const nonFit = signals.filter((s) => s.components?.non_fit && s.components?.priced !== false).length;
  if (nonFit) unknowns.push(`${nonFit} priced signal(s) have no committee fit and stay in history and out of AIX.`);
  const weak = signals.filter((s) => s.provenance_quality < 0.7).length;
  if (weak) unknowns.push(`${weak} signal(s) rely on below-filing-grade provenance.`);
  if ((score.components.crowding ?? 0) >= 0.55) unknowns.push(`Crowding is ${Math.round(score.components.crowding * 100)}%; consensus may already price part of this.`);
  if (score.components.corroborating_actors < 2) unknowns.push("No second independent actor; this could be idiosyncratic.");
  if (excluded) unknowns.push(`${excluded} amended or withdrawn row(s) sit in history and are excluded from the index; never sum them with the current rows.`);
  if (foreign) unknowns.push(`${foreign} row(s) from the other source mode sit in this database and are not cited.`);
  if (!meta.demo) {
    if (unpricedDays) unknowns.push(`${unpricedDays} unpriced day(s) for ${issuer.ticker} have no usable close; outcomes wait rather than guess.`);
    if (superseded) unknowns.push(`${superseded} superseded row(s) sit in history and are excluded from the index; never sum them with the current rows.`);
    if (withdrawn) unknowns.push(`${withdrawn} withdrawn row(s) were deleted after acceptance and stay out of the index.`);
    if (belowFloor) unknowns.push(`${belowFloor} actor(s) on this file sit below the ${AIX2.alphaUsableCohorts}-cohort floor; their alpha is the role prior.`);
    if (calibrationRows) unknowns.push(`${calibrationRows} calibration row(s) on this file contribute to priors but never create a forward ledger cohort.`);
    unknowns.push("Actor alpha is shrunk toward a role prior and is thin until cohorts accumulate.");
    if (!score.components.alpha_usable) unknowns.push(`Actor alpha needs ${AIX2.alphaUsableCohorts} closed 20-day cohorts before it moves off the role prior.`);
    if (ingestRun) {
      unknowns.push(
        `Evidence came from ingest run ${ingestRun.id} (${ingestRun.status}, started ${ingestRun.started_at})${ingestRun.finished_at ? `, finished ${ingestRun.finished_at}` : ""}.`
      );
      if (ingestRun.status === "partial" || ingestRun.status === "failed") {
        unknowns.push(
          `Ingest run ${ingestRun.id} is ${ingestRun.status}: some issuers failed, so this evidence may be incomplete.` +
          (ingestRun.error ? ` Reported error: ${ingestRun.error}` : "")
        );
      }
    } else {
      unknowns.push("No ingest run is linked to this evidence; it predates run stamping or arrived outside ingest.");
    }
  }
  if (meta.demo) {
    unknowns.push("Actor alpha is seeded fixture history, not a live measured track record.");
    unknowns.push("Demo data: synthetic events on real tickers.");
  } else {
    unknowns.push("Strength is derived from transaction value, role and clustering; a wealthy insider can outrank a more informed one.");
  }

  const questions = [
    score.direction === "bullish" ? "Has the bullish drift already happened since first disclosure?" : "Has the bearish drift already happened since first disclosure?",
    "Which counterparty or customer evidence would confirm the disclosure change?",
    "Does the position already sit in the public float and coverage?",
    signals.some((s) => s.lens === "positioning") ? "Is the positioning consistent across expiries, or a single-expiry artifact?" : "What does the options book say that filings cannot?"
  ];

  return {
    ticker: issuer.ticker,
    name: issuer.name,
    generated_at: now.toISOString(),
    direction: score.direction,
    aix: score.aix,
    tier: score.tier,
    confidence: score.confidence,
    consensus_gap: score.consensus_gap,
    thesis: thesisFor(issuer, score),
    facts,
    counters: counters.map((s) => `${s.observed_at}: ${s.title}. ${s.detail}`),
    positioning: ranked.filter((s) => s.lens === "positioning").map((s) => positioningEvidence(s)),
    unknowns,
    questions_for_agent: questions,
    components: score.components,
    provenance: ranked.map((s) => ({
      signal_id: s.id,
      source_kind: s.source_kind,
      source_id: s.source_id ?? null,
      source_ref: s.source_ref,
      source_url: s.source_url,
      observed_at: s.observed_at,
      informed_at: s.informed_at,
      publication_date: s.publication_date ?? null,
      settlement_date: s.settlement_date ?? null,
      ratio: s.ratio ?? null,
      days_to_cover: s.days_to_cover ?? null,
      days_to_cover_state: s.days_to_cover_state ?? "unavailable",
      attribution: s.source_ref ?? null,
      provenance_quality: s.provenance_quality,
      relationship: s.relationship ?? null,
      committee_fit: s.committee_fit ?? null,
      amount_low: s.amount_low ?? null,
      amount_high: s.amount_high ?? null
    })),
    reasons: score.reasons,
    methodology_version: meta.methodology_version,
    demo: meta.demo,
    source: meta.source,
    as_of: meta.as_of,
    ingest_run: ingestRun
      ? {
          run_id: ingestRun.id,
          status: ingestRun.status,
          started_at: ingestRun.started_at,
          finished_at: ingestRun.finished_at,
          partial: ingestRun.status === "partial"
        }
      : null,
    disclaimer: meta.demo
      ? `${APP_NAME} assists research. Synthetic demo events; not investment advice.`
      : `${APP_NAME} assists research. Live EDGAR filings; verify the primary document. Not investment advice.`
  };
}

function thesisFor(issuer, score) {
  const lead = score.reasons[0] ?? "thin evidence";
  const tone = score.direction === "bearish" ? "informed bearish" : score.direction === "bullish" ? "informed bullish" : "mixed";
  return `${issuer.name} (${issuer.ticker}) carries ${tone} asymmetry at AIX ${score.aix} (${score.tier}). ${lead}. Confidence ${score.confidence}; consensus gap ${score.consensus_gap}.`;
}

/** The printed assertion range, compact; an unknown band is stated rather than zeroed. */
function bandText(signal) {
  const low = signal.amount_low;
  const high = signal.amount_high;
  const part = (n) => n >= 1e6 ? `$${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n)}`;
  if (low == null && high == null) return "amount not printed";
  if (high == null) return `amount ${part(low)}+`;
  if (low == null) return `amount up to ${part(high)}`;
  return `amount ${part(low)}–${part(high)}`;
}

/** A cover state is explicit: OCC never prints the column and the FINRA sentinel is not a number. */
function sessionLabel(signal) {
  return signal.source_id === "occ-options" || signal.source_kind === "occ_options"
    ? "report session" : "settlement";
}

/** The published sentence an agent can date: both dates apart, the ratio, the cover state. */
function positioningText(signal) {
  return `published ${signal.publication_date ?? "unknown"}; `
    + `${sessionLabel(signal)} ${signal.settlement_date ?? "unknown"}; `
    + `ratio ${ratioText(signal.ratio)}; ${coverText(signal)}; `
    + `attribution ${signal.source_ref ?? "unavailable"}`;
}

function positioningEvidence(signal) {
  return {
    signal_id: signal.id,
    ticker: signal.ticker,
    direction: signal.direction,
    strength: signal.strength,
    title: signal.title,
    observed_at: signal.observed_at,
    informed_at: signal.informed_at,
    publication_date: signal.publication_date ?? null,
    settlement_date: signal.settlement_date ?? null,
    ratio: signal.ratio ?? null,
    days_to_cover: signal.days_to_cover ?? null,
    days_to_cover_state: signal.days_to_cover_state ?? "unavailable",
    attribution: signal.source_ref ?? null,
    source_ref: signal.source_ref ?? null,
    source_url: signal.source_url ?? null
  };
}

export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

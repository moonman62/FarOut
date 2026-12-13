// Pure scoring. No I/O, no clock reads: callers pass `now`.
//
// Two methodologies live here. `aix-1` is the authored demo model: strength and crowding arrive
// on the row and alpha is seeded. The live model (`aix-4`, ADR-0007, ADR-0008 and ADR-0010) derives
// strength and crowding from the filing, shrinks alpha toward a role prior, reads the source
// descriptor for the congressional band, the positioning ratio, half-life and relationship
// discount. A signal without a usable entry price, without committee fit or on an unresolved filer
// stays in history but contributes nothing to AIX. Versions never mix in one score.

import {
  AIX2, AIX2_KINDS, AIX4_KINDS, KINDS, WEIGHTS, CORROBORATION_WINDOW_DAYS, FINRA_RATIO_TIERS,
  MAX_INDEX_AGE_HALFLIVES, TIERS, METHODOLOGY_VERSION, LIVE_METHODOLOGY_VERSION, POSITIONING_BOOK_AIX,
  RATIO_TIERS, committeesForSector
} from "./config.js";
import { isBookEligible, isEligible } from "./sources/contract.js";

const DAY_MS = 86_400_000;

export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
export const round = (n, places = 4) => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};

export function daysBetween(from, to) {
  return (to.getTime() - from.getTime()) / DAY_MS;
}

const asDate = (value) => (value instanceof Date ? value : new Date(value));
const utcDay = (value) => {
  const d = asDate(value);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
};

/** Weekdays strictly after `a` up to `b`, in either order. Holidays are not modelled. */
export function tradingDaysBetween(a, b) {
  let from = utcDay(a);
  let to = utcDay(b);
  if (from > to) [from, to] = [to, from];
  let days = 0;
  for (let at = from + DAY_MS; at <= to; at += DAY_MS) {
    const weekday = new Date(at).getUTCDay();
    if (weekday !== 0 && weekday !== 6) days++;
  }
  return days;
}

// The live model is selected by version, never by a source id. `aix-4` is the current live model;
// the alias keeps older callers that only ask "is this live?" reading the same predicate.
export const isLiveVersion = (version) => version === LIVE_METHODOLOGY_VERSION;
export const isAix2 = isLiveVersion;

/** The late kind's own params; every other structural kind takes the descriptor's. */
const LIVE_KIND_TABLE = Object.freeze(AIX4_KINDS);

export function tierFor(aix) {
  return TIERS.find((t) => aix >= t.min)?.id ?? "ambient";
}

export function directionSign(direction) {
  return direction === "bearish" ? -1 : 1;
}

/* ------------------------------------------------------- derived inputs */

/** One of `ceo`, `cfo`, `director`, `ten_percent_owner` or `other`; titles fold into their role. */
export function roleKey(role) {
  const value = String(role ?? "").toLowerCase();
  if (/chief executive|\bceo\b/.test(value)) return "ceo";
  if (/chief financial|\bcfo\b/.test(value)) return "cfo";
  if (/ten[_ ]?percent|\b10\s*%/.test(value)) return "ten_percent_owner";
  if (/director/.test(value)) return "director";
  return "other";
}

export function priorForRole(role) {
  return AIX2.rolePriors[roleKey(role)] ?? AIX2.rolePriorDefault;
}

/** Provenance of the artifact class, never below the source's declared floor. */
export function effectiveProvenance(signal) {
  const floor = Number(signal.provenance_floor);
  const quality = Number(signal.provenance_quality) || 0;
  return Number.isFinite(floor) ? Math.max(quality, floor) : quality;
}

/** The source's reliability discount, as a 0–1 multiplier. */
export function reliabilityFactor(signal) {
  const discount = Number(signal.reliability_discount);
  const value = Number.isFinite(discount) ? clamp(discount, 0, 1) : 0;
  return 1 - value;
}

/** The price an entry is scored against: the reported transaction price, else the cached close. */
export function entryPrice(signal) {
  for (const raw of [signal.price_usd, signal.price_at_disclosure]) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/**
 * A price is usable when the row resolved one: a reported transaction price, or a cached close the
 * store recorded with `price_fallback`. A live row without `price_usd` never resolved, even when
 * an older authored price sits on the row.
 */
export function isPriced(signal) {
  if (signal.source === "live") {
    const reported = Number(signal.price_usd);
    if (Number.isFinite(reported) && reported > 0) return true;
    return Boolean(signal.price_fallback) && entryPrice(signal) != null;
  }
  return entryPrice(signal) != null;
}

/** The rule a positioning row falls back to when the store lost its descriptor copy. */
export const POSITIONING_FALLBACK_RULE = "corroborated_or_high";

/**
 * Whether a stored row can alert. A value-model row keeps the strength-only rule. A band-model
 * (congressional) row also needs a usable price, a resolved filer and the fit derived from the
 * actor's live assignments against the issuer sector.
 *
 * A positioning row is stricter: it is a threshold print, it must be priced, and it must clear the
 * source's separate book gate. The lens decides that, so a row whose `eligibility_rule` is missing
 * still faces the positioning gate rather than skipping it. `peers` are the issuer's current rows
 * for the second lens and `aix` is the score the gate's high-AIX escape reads; a caller with
 * neither can only refuse.
 */
export function alertEligible(signal, { peers = [], aix = null } = {}) {
  if (signal.lens === "positioning") {
    if (signal.strength_model !== "ratio_tiers") return false;
    if (!isPriced(signal)) return false;
    const rule = signal.eligibility_rule ?? POSITIONING_FALLBACK_RULE;
    const corroborated = hasSameDirectionSecondLens(signal, peers);
    if (!isEligible(rule, signal)) return false;
    return isBookEligible(rule, { ...signal, corroborated, aix });
  }
  if (signal.strength_model !== "band_midpoint") return true;
  if (!isPriced(signal)) return false;
  if (signal.actor?.status === "unresolved") return false;
  return committeeFitFor(signal.actor, signal.sector);
}

/**
 * Whether a current row may open a ledger cohort: priced, identity resolved and eligible under its
 * source's index rule. A cohort measures the lens even when the row is held from a book: the
 * separate book gate is asked later, by `ledger.isEligible` against the rank, never here.
 */
export function ledgerEligible(signal) {
  if (!isPriced(signal)) return false;
  if (signal.actor?.status === "unresolved") return false;
  if (!signal.eligibility_rule) return true;
  const fit = signal.strength_model === "band_midpoint"
    ? committeeFitFor(signal.actor, signal.sector)
    : Boolean(signal.committee_fit);
  return isEligible(signal.eligibility_rule, { ...signal, committee_fit: fit ? 1 : 0 });
}

/* ------------------------------------------------ congressional inputs */

/**
 * Fit is a join, not a stored branch: the actor's live official assignments against the sector's
 * committee jurisdictions. An unresolved filer is never a fit, whatever assignments a placeholder
 * happens to carry.
 */
export function committeeFitFor(actor, sector) {
  if (!actor || actor.status === "unresolved") return false;
  const carried = actor.committees;
  const listed = Array.isArray(carried)
    ? carried
    : carried ? String(carried).split(",") : [];
  const raw = listed.length ? listed : actor.committee ?? [];
  const entries = Array.isArray(raw) ? raw : String(raw).split(",");
  const codes = entries
    .map((entry) => (typeof entry === "string" ? entry : entry?.comcode ?? entry?.code ?? ""))
    .filter(Boolean);
  const wanted = new Set(committeesForSector(sector));
  return codes.some((code) => wanted.has(String(code).trim().toUpperCase()));
}

/** Owner relationships that trade through someone else's hand: spouse and dependent child. */
const DISCOUNTED_RELATIONSHIPS = new Set(["spouse", "dependent"]);

/**
 * The posterior-alpha multiplier for the row's owner relationship, from the source descriptor.
 * A row owned by the member (or held jointly) takes no discount.
 */
export function relationshipDiscountFor(signal) {
  if (!DISCOUNTED_RELATIONSHIPS.has(String(signal?.relationship ?? ""))) return 1;
  const value = Number(signal?.relationship_discount);
  return Number.isFinite(value) ? clamp(value, 0, 1) : 1;
}

/** The descriptor's tier edges for the band model, clamped to positive ascending numbers. */
function bandTiers(signal) {
  let raw = signal.band_tiers;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = null;
    }
  }
  if (Array.isArray(raw) && raw.length) {
    const tiers = raw.map(Number).filter((edge) => Number.isFinite(edge) && edge > 0).sort((a, b) => a - b);
    if (tiers.length) return tiers;
  }
  return AIX2.valueTiers;
}

/** The midpoint of the reported band, an exact amount's own value, or null when unknown. */
function bandMidpoint(signal) {
  const low = signal.amount_low == null ? NaN : Number(signal.amount_low);
  const high = signal.amount_high == null ? NaN : Number(signal.amount_high);
  const hasLow = Number.isFinite(low) && low >= 0;
  const hasHigh = Number.isFinite(high) && high >= 0;
  if (hasLow && hasHigh) return (low + high) / 2;
  if (hasLow) return low;
  if (hasHigh) return high;
  return null;
}

/**
 * Statutory due date: the earlier of 30 days after notification and 45 days after the trade
 * (5 U.S.C. § 13105(l)). Missing notification leaves the 45-day outer bound.
 */
export function statutoryDueDate(informedAt, notificationDate) {
  const trade = utcDay(informedAt);
  const notification = notificationDate ? utcDay(notificationDate) : NaN;
  const bounds = [trade + 45 * DAY_MS];
  if (Number.isFinite(notification)) bounds.push(notification + 30 * DAY_MS);
  return new Date(Math.min(...bounds)).toISOString().slice(0, 10);
}

/**
 * Lateness against the statutory dates. A filing after the due date is late; a filing more than 45
 * days after the trade is a late disclosure, the failure that scores as its own event.
 */
export function timelinessOf(signal) {
  const trade = utcDay(signal.informed_at);
  const filed = utcDay(signal.observed_at);
  if (!Number.isFinite(trade) || !Number.isFinite(filed)) {
    return { late: false, beyond45: false, late_disclosure: false, due_date: null, days_late: 0 };
  }
  const due = statutoryDueDate(signal.informed_at, signal.notification_date);
  const dueMs = Date.parse(`${due}T00:00:00Z`);
  const late = filed > dueMs;
  const beyond45 = filed - trade > 45 * DAY_MS;
  return {
    late,
    beyond45,
    late_disclosure: beyond45,
    due_date: due,
    days_late: late ? Math.round((filed - dueMs) / DAY_MS) : 0
  };
}

const filingKey = (signal) => signal.accession ?? signal.row_key ?? signal.external_id ?? `signal:${signal.id}`;

/** Distinct same-direction filings around this one inside the cluster or repeat window. */
function sameDirectionFilings(signal, peers, window) {
  const target = signal.direction;
  const keys = new Set([filingKey(signal)]);
  const limit = window === "cluster" ? AIX2.clusterWindowTradingDays : AIX2.repeatWindowDays;
  for (const peer of peers ?? []) {
    if (peer === signal || peer.direction !== target) continue;
    if (peer.row_key && peer.row_key === signal.row_key) continue;
    if (peer.id != null && signal.id != null && peer.id === signal.id) continue;
    // An unpriced filing is history, not consensus: it must not move another signal's counts.
    if (!isPriced(peer)) continue;
    const days = window === "cluster"
      ? tradingDaysBetween(signal.observed_at, peer.observed_at)
      : Math.abs(daysBetween(asDate(peer.observed_at), asDate(signal.observed_at)));
    if (days <= limit) keys.add(filingKey(peer));
  }
  return keys.size;
}

/**
 * Does another current signal point the same way from a different lens inside the corroboration
 * window? The second lens is what turns a lone structural print into a book candidate.
 */
export function hasSameDirectionSecondLens(signal, peers) {
  const day = utcDay(signal.observed_at);
  return (peers ?? []).some((peer) => {
    if (peer === signal || peer.lens === signal.lens || peer.direction !== signal.direction) return false;
    if (peer.id != null && signal.id != null && peer.id === signal.id) return false;
    if (!peer.lens || !isPriced(peer)) return false;
    return Math.abs(utcDay(peer.observed_at) - day) <= CORROBORATION_WINDOW_DAYS * DAY_MS;
  });
}

function valueBase(value) {
  if (!Number.isFinite(value)) return AIX2.unknownValueBase;
  return 1 + AIX2.valueTiers.filter((edge) => value >= edge).length;
}

const ROLE_LABELS = { ceo: "CEO", cfo: "CFO", ten_percent_owner: "10% owner", director: "director", other: "insider" };

const money = (value) =>
  value >= 1_000_000 ? `$${round(value / 1_000_000, 1)}M`
  : value >= 1_000 ? `$${round(value / 1_000, 0)}k`
  : `$${Math.round(value)}`;

/**
 * AIX-2 strength: value tier, role bonus, sale and plan penalties, cluster bonus, clamped 1–5.
 * A derived cluster takes `cluster_buy` or `cluster_sell` from its direction and never scores
 * below 4. Unknown values are unknown, not zero: they hold the midpoint, and a value is computed
 * from shares × entry price when the transaction price is unreported but a close exists.
 */
export function deriveStrength(signal, { role = null, peers = [], committeeFit = false } = {}) {
  if (signal.strength_model === "band_midpoint") return deriveBandStrength(signal, { committeeFit });
  if (signal.strength_model === "ratio_tiers") return deriveRatioStrength(signal);
  return deriveValueStrength(signal, { role, peers });
}

/** The row's own threshold edges, clamped to positive ascending numbers, or its kind's source edges. */
function ratioTiers(signal) {
  let raw = signal.ratio_tiers;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = null;
    }
  }
  if (Array.isArray(raw) && raw.length) {
    const tiers = raw.map(Number).filter((edge) => Number.isFinite(edge) && edge > 0).sort((a, b) => a - b);
    if (tiers.length) return tiers;
  }
  // A row without its stored edges still scores on the edges its own source publishes; a short
  // print is a percentage-change multiple, an options print a volume multiple.
  return signal.kind === "short_interest_surge" || signal.kind === "short_interest_drop"
    ? FINRA_RATIO_TIERS
    : RATIO_TIERS;
}

/**
 * Structural strength from a threshold multiple: each ascending edge the ratio reaches adds a tier.
 * Threshold sources fire only on a multiple, so the base is the count, clamped 1–5. An unknown
 * ratio holds the midpoint, like an unknown value.
 */
function deriveRatioStrength(signal) {
  const ratio = signal.ratio == null ? NaN : Number(signal.ratio);
  const tiers = ratioTiers(signal);
  const base = Number.isFinite(ratio) && ratio > 0
    ? clamp(1 + tiers.filter((edge) => ratio >= edge).length, 1, 5)
    : AIX2.unknownValueBase;
  return {
    strength: base,
    kind: signal.kind,
    base,
    strength_base: base,
    ratio: Number.isFinite(ratio) ? ratio : null,
    ratio_tiers: tiers,
    value_usd: null,
    value_source: Number.isFinite(ratio) ? "ratio" : "unknown",
    role_bonus: 0,
    sale_penalty: 0,
    plan_penalty: 0,
    cluster_bonus: 0,
    same_direction_5d: 1,
    cluster: false,
    role: null,
    committee_fit: false,
    strength_model: "ratio_tiers"
  };
}

/**
 * Congressional strength: the band midpoint through the value tiers, clamped to the descriptor's
 * cap, then one tier for committee fit up to 5. An unknown band holds the descriptor's base.
 */
function deriveBandStrength(signal, { committeeFit = false } = {}) {
  const midpoint = bandMidpoint(signal);
  const cap = clamp(Math.round(Number(signal.band_cap) || 4), 1, 5);
  const unknown = clamp(Math.round(Number(signal.band_unknown) || 3), 1, 5);
  const tiers = bandTiers(signal);
  const tierBase = midpoint == null ? unknown : 1 + tiers.filter((edge) => midpoint >= edge).length;
  const base = clamp(tierBase, 1, cap);
  const fitBonus = committeeFit ? 1 : 0;
  return {
    strength: clamp(base + fitBonus, 1, 5),
    kind: signal.kind,
    base,
    strength_base: base,
    value_usd: midpoint,
    value_source: midpoint == null ? "unknown" : "band",
    band_midpoint: midpoint,
    band_low: Number.isFinite(Number(signal.amount_low)) ? Number(signal.amount_low) : null,
    band_high: Number.isFinite(Number(signal.amount_high)) ? Number(signal.amount_high) : null,
    band_cap: cap,
    fit_bonus: fitBonus,
    committee_fit: committeeFit,
    relationship_discount: relationshipDiscountFor(signal),
    role_bonus: 0,
    sale_penalty: 0,
    plan_penalty: 0,
    cluster_bonus: 0,
    same_direction_5d: 1,
    cluster: false,
    role: null,
    strength_model: "band_midpoint"
  };
}

function deriveValueStrength(signal, { role = null, peers = [] } = {}) {
  const given = Number(signal.value_usd);
  const shares = Number(signal.shares);
  // The reported (unadjusted) price values the trade; the adjusted one drives drift.
  const price = Number.isFinite(Number(signal.raw_entry_price)) && Number(signal.raw_entry_price) > 0
    ? Number(signal.raw_entry_price)
    : entryPrice(signal);
  let valueUsd = Number.isFinite(given) && given > 0 ? given : null;
  let valueSource = valueUsd == null ? "unknown" : signal.price_fallback ? "fallback_close" : "reported";
  if (valueUsd == null && Number.isFinite(shares) && shares > 0 && price != null) {
    valueUsd = shares * price;
    valueSource = signal.price_fallback ? "fallback_close" : "computed";
  }

  const base = valueBase(valueUsd);
  const sale = signal.direction === "bearish";
  const key = roleKey(role);
  const roleBonus = !sale && AIX2.roleBonusRoles.includes(key) ? 1 : 0;
  const salePenalty = sale ? 1 : 0;
  const planPenalty = sale && signal.plan_flag ? 1 : 0;

  const sameDirection5d = sameDirectionFilings(signal, peers, "cluster");
  const cluster = sameDirection5d >= AIX2.clusterFilings;
  const clusterBonus = cluster ? 1 : 0;
  const raw = base + roleBonus - salePenalty - planPenalty + clusterBonus;
  // The kind follows the direction of the cluster and the floor belongs to every cluster. A sale
  // cluster gets its own kind so its sale-sized decay and expected move survive the cluster label.
  const kind = cluster ? (sale ? "cluster_sell" : "cluster_buy") : signal.kind;
  const strength = clamp(cluster ? Math.max(AIX2.clusterStrengthFloor, raw) : raw, 1, 5);

  return {
    strength,
    kind,
    base,
    value_usd: valueUsd,
    value_source: valueSource,
    role_bonus: roleBonus,
    sale_penalty: salePenalty,
    plan_penalty: planPenalty,
    cluster_bonus: clusterBonus,
    same_direction_5d: sameDirection5d,
    cluster,
    role: key,
    committee_fit: false,
    strength_model: "value_role"
  };
}

/** Crowding from realized drift and repeat filings; clamped 0.05–0.95, base 0.10. */
export function inferCrowding({ driftRatio = 0, repeatFilings = 1 } = {}) {
  const ratio = Number.isFinite(driftRatio) ? driftRatio : 0;
  const repeats = Math.max(1, Number(repeatFilings) || 1);
  return round(clamp(
    AIX2.crowdingBase + AIX2.crowdingDrift * Math.min(1, ratio) + AIX2.crowdingRepeat * (repeats - 1),
    AIX2.crowdingMin,
    AIX2.crowdingMax
  ));
}

/**
 * Shrunk posterior alpha: `(n × empirical + 20 × role_prior) / (n + 20)`, clamped 0.15–0.90.
 * The prior alone is returned before any cohort evidence exists; it is flagged unusable under five.
 */
export function posteriorAlpha({ role = null, cohorts = 0, hits = 0 } = {}) {
  const prior = priorForRole(role);
  const n = Math.max(0, Math.floor(Number(cohorts) || 0));
  const won = Math.min(n, Math.max(0, Number(hits) || 0));
  const empirical = n ? won / n : prior;
  const alpha = n
    ? clamp((n * empirical + AIX2.alphaShrinkage * prior) / (n + AIX2.alphaShrinkage), AIX2.alphaMin, AIX2.alphaMax)
    : prior;
  return {
    alpha: round(alpha, 6),
    prior: round(prior, 6),
    cohorts: n,
    hits: won,
    empirical: round(empirical, 6),
    usable: n >= AIX2.alphaUsableCohorts
  };
}

/**
 * Half-life and expected move for a kind. A kind the live table names wins outright; otherwise the
 * live model falls back to the row's descriptor (half-life and expected move), so a congressional
 * source never needs a branch here. Demo `aix-1` keeps the kind table.
 */
export function kindParams(kind, version = METHODOLOGY_VERSION, signal = null) {
  const base = KINDS[kind] ?? KINDS.open_market_buy;
  if (!isLiveVersion(version)) return base;
  const override = LIVE_KIND_TABLE[kind];
  if (override) return { ...base, ...override };
  const halfLife = Number(signal?.half_life_days);
  const expected = Number(signal?.expected_move);
  return {
    ...base,
    halfLife: Number.isFinite(halfLife) && halfLife > 0 ? halfLife : base.halfLife,
    expected: Number.isFinite(expected) && expected > 0 ? expected : base.expected
  };
}

function strengthReasons(derived, { priced, crowding, driftRatio, repeats, late = null, relationship = null }) {
  const reasons = [];
  if (derived.strength_model === "band_midpoint") {
    if (derived.band_midpoint == null) {
      reasons.push(`amount band unknown — strength held at the descriptor base ${derived.strength_base}`);
    } else {
      const low = derived.band_low == null ? "?" : money(derived.band_low);
      const high = derived.band_high == null ? "?" : money(derived.band_high);
      reasons.push(`band ${low}–${high}, midpoint ${money(derived.band_midpoint)} — tier base ${derived.strength_base}, capped at ${derived.band_cap}`);
    }
    if (derived.committee_fit) {
      reasons.push("committee fit on the sector adds one tier");
    } else {
      reasons.push("no committee fit — the trade stays in history and out of AIX");
    }
    if (relationship && relationship !== "self" && relationship !== "joint") {
      reasons.push(`${relationship} owner — posterior alpha discounted by ${derived.relationship_discount ?? 1}`);
    }
    if (late?.late) {
      reasons.push(`late filing: filed after the statutory due date ${late.due_date} (${late.days_late} day(s))`);
      if (late.beyond45) reasons.push("late disclosure beyond 45 days after the trade");
    }
  } else if (derived.strength_model === "ratio_tiers") {
    if (derived.ratio == null) {
      reasons.push(`ratio unknown — strength held at the midpoint ${AIX2.unknownValueBase}`);
    } else {
      const tier = derived.ratio_tiers.filter((edge) => derived.ratio >= edge).length;
      reasons.push(`${round(derived.ratio, 2)}× the baseline — threshold tier ${tier + 1} of 5`);
    }
  } else {
    if (derived.value_usd == null) {
      reasons.push(`value unknown — strength held at the midpoint ${AIX2.unknownValueBase}`);
    } else {
      reasons.push(`${money(derived.value_usd)} ${derived.sale_penalty ? "sale" : "purchase"} — value tier ${derived.base}`);
      if (derived.value_source === "fallback_close") reasons.push("value from the cached close, transaction price unreported");
    }
    if (derived.role_bonus) reasons.push(`${ROLE_LABELS[derived.role]} purchase adds a tier`);
    if (derived.sale_penalty) reasons.push("a sale removes a tier");
    if (derived.plan_penalty) reasons.push("a flagged 10b5-1 sale removes another");
    if (derived.cluster) {
      reasons.push(`${derived.same_direction_5d} same-direction filings within ${AIX2.clusterWindowTradingDays} trading days — kind ${derived.kind}, strength floored at ${AIX2.clusterStrengthFloor}`);
    }
  }
  if (driftRatio > 0) reasons.push(`price already moved ${(driftRatio * 100).toFixed(0)}% of the expected move`);
  if (repeats > 1) reasons.push(`${repeats} same-direction filings in ${AIX2.repeatWindowDays} days`);
  reasons.push(`crowding ${crowding}`);
  if (!priced) reasons.push("unpriced: no entry price — kept in history and excluded from AIX");
  return reasons;
}

/**
 * Score one signal.
 *
 * @param {object} signal mapped signal row
 * @param {object|null} actor its actor (role feeds the role prior; committees feed fit)
 * @param {Date|string} now
 * @param {number} priceNow current issuer price
 * @param {{version?:string, peers?:object[]}} options `peers` is the issuer's signal list; the
 *        caller passes it so cluster, repeat and derived inputs need no I/O.
 * @returns score evidence including `components`, `reasons`, `inIndex` and the version
 */
export function scoreSignal(
  signal, actor, now, priceNow,
  { version = METHODOLOGY_VERSION, peers = [signal], sector = null } = {}
) {
  const t = asDate(now);
  const observed = asDate(signal.observed_at);
  const informed = asDate(signal.informed_at);
  const live = isLiveVersion(version);
  const params = kindParams(signal.kind, version, signal);
  const halfLife = params.halfLife;
  const expected = params.expected;

  const ageDays = Math.max(0, daysBetween(observed, t));
  const lagDays = Math.max(0, daysBetween(informed, observed));

  // Fit is derived here, from the live assignments on the actor and the sector's jurisdictions.
  // A signal not on the band model keeps whatever fit a source wrote; a band-model row always
  // recomputes it, so a committee change shows up without re-storing the filing.
  const computedFit = signal.strength_model === "band_midpoint"
    ? committeeFitFor(actor, sector ?? signal.sector ?? null)
    : Boolean(signal.committee_fit);
  const derived = live
    ? deriveStrength(signal, { role: actor?.role ?? null, peers, committeeFit: computedFit })
    : null;
  if (derived) derived.committee_fit = computedFit;
  const strength = live ? derived.strength : signal.strength;

  const posterior = live ? posteriorAlpha({ role: actor?.role ?? null, cohorts: actor?.cohort_n, hits: actor?.cohort_hits }) : null;
  const relationshipDiscount = live ? relationshipDiscountFor(signal) : 1;
  const alpha = live
    ? round(posterior.alpha * relationshipDiscount, 6)
    : actor ? actor.alpha : null;
  const reliability = (actor && alpha != null
    ? WEIGHTS.reliabilityFloor + WEIGHTS.reliabilitySpan * alpha
    : WEIGHTS.structuralReliability) * reliabilityFactor(signal);

  const quality = (strength / 5) * effectiveProvenance(signal) * reliability;
  const recency = 0.5 ** (ageDays / halfLife);
  const lagValue = clamp(Math.log1p(lagDays) / Math.log1p(WEIGHTS.lagSaturationDays), 0, 1);

  // Aix-1 keeps its authored price; the live model requires a price the store resolved, and an
  // unpriced signal earns no weight even before the issuer filter runs.
  const priced = live ? isPriced(signal) : priceNow > 0 && signal.price_at_disclosure > 0;
  const entry = entryPrice(signal);
  // Without a current close there is no observed drift; neutral beats a fake −100%.
  const hasNow = Number(priceNow) > 0;
  const realized = priced && entry && hasNow ? directionSign(signal.direction) * (Number(priceNow) / entry - 1) : 0;
  const driftRatio = priced && hasNow && expected > 0 ? realized / expected : 0;
  const edgeRemaining = priced ? clamp(1 - realized / expected, 0, 1) : 0.5;
  const repeats = live ? sameDirectionFilings(signal, peers, "repeat") : 1;
  const crowding = live ? inferCrowding({ driftRatio, repeatFilings: repeats }) : signal.crowding;
  const late = live ? timelinessOf(signal) : null;
  // The source's eligibility rule decides index membership; a source with no rule is always
  // eligible. The rule sees the fit derived above, not a possibly stale stored placeholder.
  const policySignal = Boolean(signal.committee_fit) === computedFit
    ? signal
    : { ...signal, committee_fit: computedFit ? 1 : 0 };
  const eligibleByRule = signal.eligibility_rule ? isEligible(signal.eligibility_rule, policySignal) : true;
  // A filer the official list has not identified cannot carry actor alpha, so it waits in the queue.
  const identityResolved = !actor || actor.status !== "unresolved";
  const inIndex = (live ? priced : true) && eligibleByRule && identityResolved;

  const base = quality * recency * (WEIGHTS.lagFloor + WEIGHTS.lagSpan * lagValue);

  const components = {
    strength: round(strength, 2),
    // `priced` is the price gate alone; `in_index` is every gate together. A priced non-fit row is
    // history, not "unpriced", so the two facts never collapse into one.
    priced,
    in_index: inIndex,
    committee_fit: computedFit,
    non_fit: !computedFit && Boolean(signal.eligibility_rule),
    eligible_by_rule: eligibleByRule,
    identity_resolved: identityResolved,
    strength_model: signal.strength_model ?? "value_role",
    crowding: round(crowding),
    realized: round(realized),
    drift_ratio: round(driftRatio),
    repeat_filings_30d: repeats,
    edge: round(edgeRemaining)
  };
  if (live) {
    Object.assign(components, {
      strength_base: derived.base,
      value_usd: derived.value_usd == null ? null : round(derived.value_usd, 2),
      value_source: derived.value_source,
      ratio: derived.ratio ?? null,
      ratio_tiers: derived.ratio_tiers ?? null,
      role_bonus: derived.role_bonus,
      sale_penalty: derived.sale_penalty,
      plan_penalty: derived.plan_penalty,
      cluster_bonus: derived.cluster_bonus,
      cluster: derived.cluster,
      same_direction_5d: derived.same_direction_5d,
      kind: derived.kind,
      strength_model: derived.strength_model,
      committee_fit: derived.committee_fit,
      fit_bonus: derived.fit_bonus ?? 0,
      band_midpoint: derived.band_midpoint == null ? null : round(derived.band_midpoint, 2),
      band_low: derived.band_low ?? null,
      band_high: derived.band_high ?? null,
      band_cap: derived.band_cap ?? null,
      relationship: signal.relationship ?? "self",
      relationship_discount: relationshipDiscount,
      late: late.late,
      late_disclosure: late.late_disclosure,
      due_date: late.due_date,
      timeliness: late.late ? "late" : "on_time",
      half_life_days: halfLife,
      expected_move: expected,
      eligible_by_rule: eligibleByRule,
      alpha: alpha,
      alpha_prior: posterior.prior,
      alpha_before_relationship: posterior.alpha,
      alpha_cohorts: posterior.cohorts,
      alpha_empirical: posterior.empirical,
      alpha_usable: posterior.usable,
      split_adjustment: signal.split_factor ?? 1
    });
    components.reasons = strengthReasons(derived, {
      priced, crowding, driftRatio, repeats, late, relationship: signal.relationship
    });
    if (!eligibleByRule) components.reasons.push(`excluded by the source eligibility rule "${signal.eligibility_rule}"`);
    if (!identityResolved) components.reasons.push("unresolved filer: the identity queue holds it out of AIX");
    if (relationshipDiscount < 1) {
      components.reasons.push(`${signal.relationship} owner: posterior alpha ${posterior.alpha} discounted to ${alpha}`);
    }
    if (posterior.usable) {
      components.reasons.push(`actor alpha ${alpha} from ${posterior.cohorts} cohorts against a ${posterior.prior} prior`);
    } else {
      components.reasons.push(`actor alpha ${alpha} held near the ${posterior.prior} prior — thin at ${posterior.cohorts} cohort(s), usable from ${AIX2.alphaUsableCohorts}`);
    }
  }

  return {
    weight: inIndex ? base : 0,
    quality,
    recency,
    lagDays,
    lagValue,
    realized,
    edgeRemaining,
    crowding,
    priced,
    inIndex,
    eligible: ageDays <= halfLife * MAX_INDEX_AGE_HALFLIVES,
    ageDays,
    components,
    reasons: components.reasons ?? [],
    methodology_version: version
  };
}

export function scoreIssuer(issuer, signals, now, priceNow, actorById, { version = METHODOLOGY_VERSION } = {}) {
  const t = asDate(now);
  const live = isAix2(version);
  const scored = signals
    .map((s) => {
      const actor = s.actor_id ? actorById.get(s.actor_id) : null;
      return {
        signal: s, actor,
        ...scoreSignal(s, actor, t, priceNow, { version, peers: signals, sector: issuer.sector })
      };
    })
    .filter((s) => s.eligible);

  // AIX gating: unpriced signals reach history's counts and reasons but never the index; a priced
  // non-fit row is a separate gate and keeps its own count, so the copy can tell them apart.
  const indexed = live ? scored.filter((s) => s.inIndex) : scored;
  const unpriced = live ? scored.filter((s) => !s.priced).length : 0;
  const nonFit = live ? scored.filter((s) => s.priced && !s.components.eligible_by_rule).length : 0;
  const unresolved = live ? scored.filter((s) => s.priced && !s.components.identity_resolved).length : 0;

  const bull = indexed.filter((s) => s.signal.direction === "bullish");
  const bear = indexed.filter((s) => s.signal.direction === "bearish");
  const bullSum = bull.reduce((n, s) => n + s.weight, 0);
  const bearSum = bear.reduce((n, s) => n + s.weight, 0);
  const dominant = bullSum >= bearSum ? bull : bear;
  const direction = dominant.length === 0 ? "neutral" : bullSum >= bearSum ? "bullish" : "bearish";

  const top = dominant.slice(0, 3);
  const conviction = top.reduce((n, s) => n + s.weight, 0);
  const newest = indexed[0];

  const windowStart = newest ? asDate(newest.signal.observed_at).getTime() - CORROBORATION_WINDOW_DAYS * DAY_MS : 0;
  const actors = new Set(
    dominant
      .filter((s) => s.actor && asDate(s.signal.observed_at).getTime() >= windowStart)
      .map((s) => s.actor.id)
  );
  const corroborationBonus = WEIGHTS.corroborationStep * Math.min(WEIGHTS.corroborationCap, Math.max(0, actors.size - 1));

  const dominantAge = newest ? daysBetween(asDate(newest.signal.observed_at), t) : Infinity;
  const freshness = Number.isFinite(dominantAge) ? 0.5 ** (Math.max(0, dominantAge) / WEIGHTS.freshnessHalfLife) : 0;

  const weightedMean = (key) => {
    const pool = dominant.length ? dominant : indexed;
    const total = pool.reduce((n, s) => n + s.weight, 0);
    if (!total) return key === "edgeRemaining" ? 0.5 : 0;
    return pool.reduce((n, s) => n + s.weight * s[key], 0) / total;
  };
  const weightedComponent = (key) => {
    const pool = dominant.length ? dominant : indexed;
    const total = pool.reduce((n, s) => n + s.weight, 0);
    if (!total) return 0;
    return pool.reduce((n, s) => n + s.weight * (s.components[key] ?? 0), 0) / total;
  };
  const crowdingValue = weightedMean("crowding");
  const edge = dominant.length ? weightedMean("edgeRemaining") : 0.5;
  const lensCompleteness = new Set(scored.map((s) => s.signal.lens)).size / 3;
  const meanProvenance = scored.length ? scored.reduce((n, s) => n + effectiveProvenance(s.signal), 0) / scored.length : 0;

  const confidence = clamp(0.5 * meanProvenance + 0.3 * Math.min(1, actors.size / 3) + 0.2 * lensCompleteness, 0, 1);

  let aix = 0;
  if (dominant.length) {
    const raw = (conviction * (1 + corroborationBonus) * 100) / WEIGHTS.scaleDivisor;
    const base = 100 * Math.tanh(raw / WEIGHTS.tanhDivisor);
    const crowdFactor = WEIGHTS.crowdingFloor + WEIGHTS.crowdingSpan * (1 - crowdingValue);
    const edgeFactor = WEIGHTS.edgeFloor + WEIGHTS.edgeSpan * edge;
    const freshFactor = WEIGHTS.freshnessFloor + WEIGHTS.freshnessSpan * freshness;
    aix = Math.round(clamp(base * crowdFactor * edgeFactor * freshFactor, 0, 100));
  }

  const consensusGap = Math.round(100 * Math.tanh((bullSum - bearSum) / 2));
  const pricedSince = issuer && dominant.length && Number(priceNow) > 0 && startPrice(dominant)
    ? round(directionSign(direction) * (priceNow / startPrice(dominant) - 1), 4)
    : 0;

  // The book gate is a second, stricter question than the index rule. It is asked after AIX exists
  // so the high-AIX escape can read it, and it reads corroboration derived from the peers, not a
  // source id. A rule with no separate gate is book-eligible whenever it is index-eligible.
  let bookEligible = false;
  let bookHeld = 0;
  for (const s of scored) {
    const corroborated = live && hasSameDirectionSecondLens(s.signal, signals);
    s.components.corroborated = corroborated;
    const rule = s.signal.eligibility_rule
      ?? (s.signal.lens === "positioning" ? POSITIONING_FALLBACK_RULE : null);
    // The lens, not the presence of a copied descriptor field, decides whether there is a gate.
    s.components.book_eligible_by_rule = live
      ? (!rule || (s.components.eligible_by_rule
          && isBookEligible(rule, { ...s.signal, corroborated, aix })))
      : true;
    if (s.priced && s.components.identity_resolved && s.components.book_eligible_by_rule) bookEligible = true;
    if (s.components.eligible_by_rule && !s.components.book_eligible_by_rule) {
      bookHeld++;
      s.components.reasons.push("index alone: a book slot needs a same-direction second lens or a high AIX");
    }
  }

  const components = {
    conviction: round(conviction),
    crowding: round(crowdingValue),
    edge: round(edge),
    corroboration_bonus: round(corroborationBonus),
    corroborating_actors: actors.size,
    freshness: round(freshness),
    lag_days: round(weightedMean("lagDays"), 1),
    lens_completeness: round(lensCompleteness),
    mean_provenance: round(meanProvenance),
    confidence: round(confidence),
    version
  };
  if (live) {
    Object.assign(components, {
      derived_strength: round(weightedComponent("strength"), 2),
      drift_ratio: round(weightedComponent("drift_ratio")),
      repeat_filings_30d: round(weightedComponent("repeat_filings_30d"), 1),
      mean_alpha: round(weightedComponent("alpha")),
      alpha_usable: indexed.some((s) => s.components.alpha_usable),
      clusters: indexed.filter((s) => s.components.cluster).length,
      priced_count: indexed.length,
      fit_count: indexed.filter((s) => s.components.committee_fit).length,
      resolved_count: indexed.filter((s) => s.components.identity_resolved).length,
      unpriced_count: unpriced,
      non_fit_count: nonFit,
      unresolved_count: unresolved,
      // Price alone is not enough for a book. This is the explicit conjunction ADR-0006 needs:
      // a priced, identity-resolved row that also cleared the rule's separate book gate.
      // `priced` above is kept as the issuer's index count for display and older payloads.
      book_eligible: bookEligible,
      corroborated: scored.some((s) => s.components.corroborated),
      priced: indexed.length > 0
    });
  }

  return {
    ticker: issuer.ticker,
    name: issuer.name,
    sector: issuer.sector,
    aix,
    tier: tierFor(aix),
    direction,
    confidence: round(confidence),
    consensus_gap: consensusGap,
    signal_count: signals.length,
    eligible_count: indexed.length,
    unpriced_count: unpriced,
    non_fit_count: nonFit,
    lenses: [...new Set(scored.map((s) => s.signal.lens))],
    priced_since: pricedSince,
    components,
    reasons: buildReasons({
      dominant, actors, crowding: crowdingValue, pricedSince, lensCompleteness, freshness, scored, live,
      unpriced, nonFit, unresolved, indexed: indexed.length, bookHeld, components
    }),
    methodology_version: version
  };
}

function startPrice(dominant) {
  const oldest = dominant.at(-1);
  return oldest ? Math.min(...dominant.map((s) => s.signal.price_at_disclosure)) : 0;
}

function buildReasons({
  dominant, actors, crowding, pricedSince, lensCompleteness, freshness, scored, live = false,
  unpriced = 0, nonFit = 0, unresolved = 0, indexed = 0, bookHeld = 0, components = {}
}) {
  const reasons = [];
  if (live) {
    reasons.push(
      `${scored.length - unpriced} of ${scored.length} signals priced; ` +
      `${unpriced} unpriced, ${nonFit} non-fit, ${unresolved} unresolved filer(s) held out of AIX`
    );
    if (!scored.length) reasons.push("no eligible signal in three half-lives");
    else if (!indexed) {
      if (unpriced) reasons.push("no priced signal — AIX stays 0 until a close exists");
      if (nonFit) reasons.push("no committee fit — a priced non-fit trade stays in history");
      if (unresolved) reasons.push("no resolved filer — the identity queue holds these trades out of AIX");
    }
    if (scored.length - unpriced) {
      reasons.push(`weighted derived strength ${components.derived_strength} over ${components.priced_count} priced signal(s)`);
      reasons.push(
        `crowding ${components.crowding} from a ${components.drift_ratio}× expected drift and ` +
        `${components.repeat_filings_30d} same-direction filing(s) in ${AIX2.repeatWindowDays} days`
      );
      reasons.push(
        components.alpha_usable
          ? `actor alpha ${components.mean_alpha} from measured 20-day cohorts`
          : `actor alpha ${components.mean_alpha} held near the role prior — thin until ${AIX2.alphaUsableCohorts} cohorts`
      );
      if (components.clusters) reasons.push(`${components.clusters} open-market purchase cluster(s) at strength floor ${AIX2.clusterStrengthFloor}`);
    }
    if (bookHeld) {
      reasons.push(
        `${bookHeld} index-eligible signal(s) held from the book: no same-direction second lens ` +
        `and AIX below ${POSITIONING_BOOK_AIX}`
      );
    }
  }
  if (actors.size >= 2) {
    const orgs = new Set(dominant.filter((s) => s.actor?.org).map((s) => s.actor.org));
    reasons.push(`${actors.size} independent actors${orgs.size ? ` (${[...orgs].slice(0, 2).join(", ")})` : ""} point the same way within ${CORROBORATION_WINDOW_DAYS} days`);
  }
  const primary = scored.filter((s) => effectiveProvenance(s.signal) >= 0.85).length;
  if (primary) reasons.push(`${primary} primary-source ${primary === 1 ? "filing" : "filings"} back the read`);
  const avgLag = dominant.length ? dominant.reduce((n, s) => n + s.lagDays, 0) / dominant.length : 0;
  if (avgLag >= 14) reasons.push(`average disclosure lag ${Math.round(avgLag)}d — the market learned late`);
  if (Math.abs(pricedSince) >= 0.01) {
    reasons.push(`price already ${pricedSince > 0 ? "+" : ""}${(pricedSince * 100).toFixed(1)}% in the signal's direction since first disclosure`);
  }
  if (crowding >= 0.55) reasons.push(`crowded: ${Math.round(crowding * 100)}% of this read is already public`);
  if (lensCompleteness < 0.67) reasons.push(`single-angle evidence (${Math.round(lensCompleteness * 3)}/3 lenses)`);
  if (freshness < 0.4) reasons.push(`newest signal is fading (freshness ${freshness.toFixed(2)})`);
  if (!reasons.length) reasons.push("thin, fresh evidence — monitor before acting");
  return reasons;
}

export function rankIssuers(rows, actors, now = new Date(), options = {}) {
  const actorById = new Map(actors.map((a) => [a.id, a]));
  return rows
    .map(({ issuer, signals }) => ({
      issuer,
      score: scoreIssuer(issuer, signals, now, issuer.price_now ?? issuer.price, actorById, options)
    }))
    .sort((a, b) => b.score.aix - a.score.aix || b.score.components.freshness - a.score.components.freshness);
}

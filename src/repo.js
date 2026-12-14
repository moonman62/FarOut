// All SQL lives here. Routes never compose SQL.

import { LIVE_METHODOLOGY_VERSION, METHODOLOGY_VERSION } from "./config.js";
import { parseContractKey } from "./contracts.js";
import { metal } from "./metals.js";
import { clamp, entryPrice, isPriced } from "./scoring.js";

const mapIssuer = (r) => ({
  ticker: r.ticker, name: r.name, sector: r.sector, industry: r.industry, cik: r.cik,
  market_cap: r.market_cap, float_shares: r.float_shares, float_fetched_at: r.float_fetched_at ?? null,
  avg_volume: r.avg_volume,
  price: r.price, price_5d_ago: r.price_5d_ago, description: r.description,
  tags: JSON.parse(r.tag_json || "[]"), analyst_coverage: r.analyst_coverage, social_heat: r.social_heat,
  subject_class: r.subject_class ?? "issuer", contract_root: r.contract_root ?? null,
  contract_month: r.contract_month ?? null, contract_first_notice_day: r.contract_first_notice_day ?? null
});

const mapActor = (r) => ({
  id: r.id, name: r.name, kind: r.kind, role: r.role, org: r.org, party: r.party,
  committee: r.committee, committees: r.committees ? String(r.committees).split(",") : [],
  alpha: r.alpha, hit_rate: r.hit_rate, sample_size: r.sample_size, bio: r.bio,
  status: r.status ?? "resolved", chamber: r.chamber ?? null, state: r.state ?? null,
  district: r.district ?? null, bioguide_id: r.bioguide_id ?? null,
  queue_reason: r.queue_reason ?? null, resolved_at: r.resolved_at ?? null
});

const byPublicDay = "COALESCE(NULLIF(s.publication_date, ''), substr(s.observed_at, 1, 10))";

// The documented cover states. A stored state wins; an older row without one is derived from the
// number alone, which can never recover `no_adv` because zero ADV was not stored beside it.
const COVER_STATES = new Set(["reported", "sentinel", "no_adv", "unavailable"]);
const daysToCoverState = (row) => {
  const stored = String(row.days_to_cover_state ?? "");
  if (COVER_STATES.has(stored)) return stored;
  if (row.days_to_cover == null) return "unavailable";
  if (Number(row.days_to_cover) === 999.99) return "sentinel";
  return "reported";
};

const mapSignal = (r) => ({
  id: r.id, external_id: r.external_id, ticker: r.ticker, actor_id: r.actor_id, lens: r.lens,
  kind: r.kind, direction: r.direction, title: r.title, detail: r.detail, strength: r.strength,
  informed_at: r.informed_at, observed_at: r.observed_at, source_kind: r.source_kind,
  source_ref: r.source_ref, source_url: r.source_url, excerpt: r.excerpt,
  provenance_quality: r.provenance_quality, crowding: r.crowding,
  price_at_disclosure: r.price_at_disclosure, cluster_key: r.cluster_key, status: r.status,
  source: r.source ?? "demo", as_of: r.as_of ?? null,
  demo: (r.source ?? "demo") === "demo",
  superseded_by: r.superseded_by ?? null, withdrawn_at: r.withdrawn_at ?? null, row_key: r.row_key ?? null,
  co_owner_json: r.co_owner_json ?? "[]", co_owners: JSON.parse(r.co_owner_json || "[]"),
  accession: r.accession ?? null, table: r.table ?? null, row_index: r.row_index ?? null,
  asset: r.asset ?? null, relationship: r.relationship ?? null,
  committee_fit: Boolean(r.committee_fit), amount_low: r.amount_low ?? null, amount_high: r.amount_high ?? null,
  source_id: r.source_id ?? null, provenance_floor: r.provenance_floor ?? null,
  reliability_discount: r.reliability_discount ?? null, eligibility_rule: r.eligibility_rule ?? null,
  expected_move: r.expected_move ?? null, lag_kind: r.lag_kind ?? null,
  strength_model: r.strength_model ?? null, band_cap: r.band_cap ?? null, band_unknown: r.band_unknown ?? null,
  band_tiers: r.band_tiers_json ?? null, relationship_discount: r.relationship_discount ?? null,
  half_life_days: r.half_life_days ?? null, notification_date: r.notification_date ?? null,
  publication_date: r.publication_date ?? null, settlement_date: r.settlement_date ?? null,
  ratio: r.ratio ?? null, days_to_cover: r.days_to_cover ?? null, ratio_tiers: r.ratio_tiers_json ?? null,
  anticipatory: Boolean(r.anticipatory),
  days_to_cover_state: daysToCoverState(r), attribution: r.source_ref ?? null,
  sector: r.issuer_sector ?? null,
  document_type: r.document_type ?? null, plan_flag: Boolean(r.plan_flag),
  timeliness: r.timeliness ?? null, raw_path: r.raw_path ?? null,
  shares: r.shares ?? null, price_usd: r.price_usd ?? null, value_usd: r.value_usd ?? null,
  price_fallback: Boolean(r.price_fallback),
  ingest_run_id: r.ingest_run_id ?? null,
  raw_pruned_at: r.raw_pruned_at ?? null,
  calibration: Boolean(r.calibration),
  calibration_run: r.calibration_run ?? null,
  entry_price: entryPrice(r),
  raw_entry_price: entryPrice(r),
  priced: isPriced({ ...r, source: r.source ?? "demo" }),
  lag_days: r.informed_at && r.observed_at
    ? Math.max(0, Math.round((Date.parse(r.observed_at) - Date.parse(r.informed_at)) / 86_400_000))
    : 0,
  actor: r.actor_name ? {
    id: r.actor_id, name: r.actor_name, kind: r.actor_kind, role: r.actor_role_now ?? r.actor_role,
    org: r.actor_org, alpha: r.actor_alpha, status: r.actor_status ?? "resolved",
    chamber: r.actor_chamber ?? null,
    committee: r.actor_committee ?? null,
    committees: r.actor_committee ? String(r.actor_committee).split(",") : []
  } : null
});

const SIGNAL_SELECT = `
  SELECT s.*, a.name AS actor_name, a.kind AS actor_kind, a.role AS actor_role_now,
         a.org AS actor_org, a.alpha AS actor_alpha, a.status AS actor_status, a.chamber AS actor_chamber,
         a.committee AS actor_committee,
         i.sector AS issuer_sector
  FROM signals s
  LEFT JOIN actors a ON a.id = s.actor_id
  LEFT JOIN issuers i ON i.ticker = s.ticker`;

/**
 * The index a score or ledger build may read: a row a later document replaced, or that a
 * post-acceptance deletion withdrew, stays in history but never counts twice.
 */
export const CURRENT_SIGNAL = "s.superseded_by IS NULL AND s.withdrawn_at IS NULL";

export function getMetaValue(db, key) {
  return db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value ?? null;
}

export function setMetaValue(db, key, value) {
  db.prepare("INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value));
}

export function clearMetaValue(db, key) {
  db.prepare("DELETE FROM meta WHERE key = ?").run(key);
}

/** Every response's provenance comes from the selected database, never a constant. */
export function dataMeta(db) {
  const demo = (getMetaValue(db, "demo") ?? "true") === "true";
  return {
    demo,
    source: getMetaValue(db, "source") ?? (demo ? "demo" : "live"),
    as_of: getMetaValue(db, "as_of") || null,
    methodology_version: getMetaValue(db, "methodology_version") ?? (demo ? METHODOLOGY_VERSION : LIVE_METHODOLOGY_VERSION)
  };
}

export function countIssuers(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM issuers").get().n;
}

export function countSignals(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM signals").get().n;
}

export function listIssuers(db, { q, sector, subjectClass, limit = 50, offset = 0 } = {}) {
  const where = [];
  const params = [];
  if (q) { where.push("(ticker LIKE ? OR name LIKE ?)"); params.push(`%${q}%`, `%${q}%`); }
  if (sector) { where.push("sector = ?"); params.push(sector); }
  if (subjectClass) { where.push("subject_class = ?"); params.push(subjectClass); }
  const sql = `SELECT * FROM issuers ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ticker LIMIT ? OFFSET ?`;
  return db.prepare(sql).all(...params, clamp(limit, 1, 100), offset).map((row) => withPriceNow(db, mapIssuer(row)));
}

export function getIssuer(db, ticker) {
  const row = db.prepare("SELECT * FROM issuers WHERE ticker = ?").get(String(ticker).toUpperCase());
  return row ? withPriceNow(db, mapIssuer(row)) : null;
}

export function allIssuers(db) {
  return db.prepare("SELECT * FROM issuers ORDER BY ticker").all().map((row) => withPriceNow(db, mapIssuer(row)));
}

/** Latest cached close, or null when the name has never printed one. */
export function latestClose(db, ticker, onOrBefore = null) {
  const symbol = String(ticker).toUpperCase();
  const row = onOrBefore
    ? db.prepare("SELECT close FROM price_bars WHERE ticker = ? AND d <= ? ORDER BY d DESC LIMIT 1").get(symbol, onOrBefore)
    : db.prepare("SELECT close FROM price_bars WHERE ticker = ? ORDER BY d DESC LIMIT 1").get(symbol);
  return row?.close ?? null;
}

/**
 * A live issuer row keeps its price at 0; the current close comes from the cache. Demo rows keep
 * their authored price. `price_now` is what scoring reads, so drift works on both desks.
 */
function withPriceNow(db, issuer) {
  if (!issuer) return issuer;
  return { ...issuer, price_now: issuer.price > 0 ? issuer.price : latestClose(db, issuer.ticker) ?? 0 };
}

/**
 * Split-adjust the disclosure prices of a live row so drift compares today's close with a
 * like-for-like price. The stored share count and value are already split-invariant, so only the
 * prices move; `raw_entry_price` keeps the reported figure for value derivation.
 *
 * `today` is the clock's reference day (default: the wall clock), so a backdated run adjusts only
 * the splits it could have seen.
 */
function withAdjustedPrices(db, signal, today = null) {
  if (!signal || signal.source !== "live" || !signal.informed_at) return signal;
  const reference = today ?? new Date().toISOString().slice(0, 10);
  if (signal.informed_at.slice(0, 10) >= reference) return signal;
  const factor = splitFactor(db, signal.ticker, signal.informed_at.slice(0, 10), reference);
  if (factor === 1) return signal;
  // A 2:1 split multiplies the split factor by 2; the pre-split price in today's units is / 2.
  const adjust = (value) => (value == null ? value : value / factor);
  return {
    ...signal,
    price_at_disclosure: adjust(signal.price_at_disclosure),
    price_usd: adjust(signal.price_usd),
    entry_price: adjust(signal.entry_price),
    split_factor: factor
  };
}

export function priceHistory(db, ticker, days = 60) {
  return db.prepare("SELECT d, close FROM price_points WHERE ticker = ? ORDER BY d DESC LIMIT ?").all(String(ticker).toUpperCase(), days).reverse();
}

export function signalsForIssuer(db, ticker, { currentOnly = true, today = null } = {}) {
  const where = currentOnly ? `AND ${CURRENT_SIGNAL}` : "";
  return db.prepare(`${SIGNAL_SELECT} WHERE s.ticker = ? ${where} ORDER BY s.observed_at DESC, s.id DESC`).all(String(ticker).toUpperCase())
    .map((r) => withAdjustedPrices(db, mapSignal(r), today));
}

export function allSignals(db, { today = null } = {}) {
  return db.prepare(`${SIGNAL_SELECT} WHERE ${CURRENT_SIGNAL} ORDER BY s.observed_at DESC, s.id DESC`).all()
    .map((r) => withAdjustedPrices(db, mapSignal(r), today));
}

export function issuerSignalGroups(db, { today = null } = {}) {
  const issuers = allIssuers(db);
  const byTicker = new Map(issuers.map((i) => [i.ticker, []]));
  for (const s of allSignals(db, { today })) byTicker.get(s.ticker)?.push(s);
  return issuers.map((issuer) => ({ issuer, signals: byTicker.get(issuer.ticker) ?? [] }));
}

export function filterSignals(db, { lens, kind, direction, ticker, since, min_strength, limit = 50, offset = 0, today = null }) {
  const where = [CURRENT_SIGNAL];
  const params = [];
  if (lens) { where.push("s.lens = ?"); params.push(lens); }
  if (kind) { where.push("s.kind = ?"); params.push(kind); }
  if (direction) { where.push("s.direction = ?"); params.push(direction); }
  if (ticker) { where.push("s.ticker = ?"); params.push(String(ticker).toUpperCase()); }
  if (since) { where.push(`${byPublicDay} >= ?`); params.push(since); }
  if (min_strength) { where.push("s.strength >= ?"); params.push(Number(min_strength)); }
  const sql = `${SIGNAL_SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY s.observed_at DESC, s.id DESC LIMIT ? OFFSET ?`;
  return db.prepare(sql).all(...params, clamp(limit, 1, 100), offset)
    .map((r) => withAdjustedPrices(db, mapSignal(r), today));
}

export function getSignal(db, id, { today = null } = {}) {
  const row = db.prepare(`${SIGNAL_SELECT} WHERE s.id = ?`).get(id);
  return row ? withAdjustedPrices(db, mapSignal(row), today) : null;
}

export function listActors(db, { kind, status, sort = "alpha", limit = 50, offset = 0 } = {}) {
  const order = sort === "signals" ? "signal_count DESC, alpha DESC" : "alpha DESC, signal_count DESC";
  const where = [];
  const params = [];
  if (kind) { where.push("kind = ?"); params.push(kind); }
  if (status) { where.push("a.status = ?"); params.push(status); }
  return db.prepare(`
    SELECT a.*, (SELECT COUNT(*) FROM signals s WHERE s.actor_id = a.id) AS signal_count,
      (SELECT group_concat(mc.comcode) FROM member_committees mc WHERE mc.bioguide_id = a.bioguide_id) AS committees
    FROM actors a ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...params, clamp(limit, 1, 100), offset)
    .map((r) => ({ ...mapActor(r), signal_count: r.signal_count }));
}

export function getActor(db, id) {
  const row = db.prepare("SELECT * FROM actors WHERE id = ?").get(id);
  if (!row) return null;
  const signals = db.prepare(`${SIGNAL_SELECT} WHERE s.actor_id = ? ORDER BY s.observed_at DESC LIMIT 20`).all(id).map(mapSignal);
  const actor = mapActor(row);
  actor.committees = committeesOf(db, actor);
  return { ...actor, signals };
}

/**
 * Committee labels for an actor: the official assignments when the actor is a member, otherwise a
 * demo actor's authored committee name. A live unresolved filer has no official answer yet.
 */
function committeesOf(db, actor) {
  if (actor.bioguide_id) return memberCommittees(db, actor.bioguide_id);
  if (!actor.committee) return [];
  return String(actor.committee).split(",").map((name) => ({
    comcode: null, rank: null, name: name.trim()
  })).filter((entry) => entry.name);
}

/** Owner-relationship mix across an actor's current rows, for the member page. */
export function relationshipMix(db, actorId) {
  const counts = { self: 0, spouse: 0, dependent: 0, joint: 0, total: 0 };
  const rows = db.prepare(`
    SELECT s.relationship AS relationship, COUNT(*) AS n
    FROM signals s WHERE s.actor_id = ? AND s.relationship IS NOT NULL AND ${CURRENT_SIGNAL}
    GROUP BY s.relationship`).all(actorId);
  for (const row of rows) {
    if (!(row.relationship in counts)) continue;
    counts[row.relationship] = row.n;
    counts.total += row.n;
  }
  return counts;
}

/**
 * Per-actor 20-day closed cohort evidence: one row per cohort with its `hit`. Cohorts carry the
 * signal link and the direction-signed excess return; `outcomes.hit` wins when the ledger wrote one.
 */
export function actorEvidence(db) {
  const rows = db.prepare(`
    SELECT s.actor_id AS actor_id, c.id AS cohort_id,
           MAX(COALESCE(o.hit, CASE WHEN c.excess_return > 0 THEN 1 ELSE 0 END)) AS hit
    FROM cohorts c
    JOIN signals s ON s.id = c.signal_id
    LEFT JOIN outcomes o ON o.cohort_id = c.id AND o.horizon_days = 20
    WHERE c.horizon_days = 20 AND c.state = 'closed' AND s.actor_id IS NOT NULL
      AND (o.hit IS NOT NULL OR c.excess_return IS NOT NULL)
    GROUP BY c.id`).all();
  const map = new Map();
  for (const row of rows) {
    const entry = map.get(row.actor_id) ?? { n: 0, hits: 0 };
    entry.n += 1;
    if (row.hit) entry.hits += 1;
    map.set(row.actor_id, entry);
  }
  return map;
}

/** Actors with their cohort evidence attached, ready for posterior alpha. */
export function actorsWithEvidence(db, options = {}) {
  const evidence = actorEvidence(db);
  return listActors(db, options).map((actor) => {
    const row = evidence.get(actor.id);
    return { ...actor, cohort_n: row?.n ?? 0, cohort_hits: row?.hits ?? 0 };
  });
}

/**
 * Live signals of one direction on one ticker since a day, with the actor role joined. The store
 * uses this to derive cluster and repeat evidence it cannot see from a single filing.
 */
export function recentSameDirectionSignals(db, { ticker, direction, sinceDay, excludeRowKey = null }) {
  return db.prepare(`
    SELECT s.id, s.row_key, s.accession, s.kind, s.direction, s.observed_at, s.value_usd, s.shares,
           s.price_usd, s.price_at_disclosure, s.price_fallback, s.plan_flag, s.provenance_quality,
           s.source, s.title, s.strength, COALESCE(s.actor_role, a.role) AS actor_role
    FROM signals s LEFT JOIN actors a ON a.id = s.actor_id
    WHERE s.ticker = ? AND s.direction = ? AND s.source = 'live' AND s.observed_at >= ?
      AND ${CURRENT_SIGNAL}
      AND (? IS NULL OR s.row_key <> ?)
    ORDER BY s.observed_at DESC`)
    .all(String(ticker).toUpperCase(), direction, sinceDay, excludeRowKey, excludeRowKey);
}

/** Refresh the derived columns of a row a later filing changed the evidence for. */
export function updateSignalDerived(db, rowKey, { strength, kind, crowding, title = null }) {
  db.prepare("UPDATE signals SET strength = ?, kind = ?, crowding = ?, title = COALESCE(?, title) WHERE row_key = ?")
    .run(strength, kind, crowding, title, rowKey);
}

/** Every signal a promoted actor holds, with the joined actor and issuer sector for re-derivation. */
export function signalsForActor(db, actorId) {
  return db.prepare(`${SIGNAL_SELECT} WHERE s.actor_id = ? ORDER BY s.id`).all(actorId).map(mapSignal);
}

/** Overwrite the derived fit and strength of one row after an identity resolution. */
export function updateSignalFit(db, id, { committeeFit, strength }) {
  db.prepare("UPDATE signals SET committee_fit = ?, strength = ? WHERE id = ?")
    .run(committeeFit ? 1 : 0, strength, Number(id));
}

/** Unpriced days recorded for an issuer; a brief states them rather than hiding the outage. */
export function countUnpricedDays(db, ticker) {
  return db.prepare("SELECT COUNT(*) AS n FROM price_unpriced_days WHERE ticker = ?")
    .get(String(ticker).toUpperCase()).n;
}

/** Distinct actors on the issuer's current live rows whose 20-day cohort evidence is under `floor`. */
export function actorsBelowCohortFloor(db, ticker, floor) {
  return db.prepare(`
    SELECT COUNT(*) AS n FROM (
      SELECT s.actor_id FROM signals s
      WHERE s.ticker = ? AND s.source = 'live' AND s.actor_id IS NOT NULL AND ${CURRENT_SIGNAL}
      GROUP BY s.actor_id
      HAVING (SELECT COUNT(*) FROM cohorts c JOIN signals x ON x.id = c.signal_id
              WHERE x.actor_id = s.actor_id AND c.horizon_days = 20 AND c.state = 'closed') < ?
    )`).get(String(ticker).toUpperCase(), floor).n;
}

export function listNotes(db, ticker) {
  return db.prepare("SELECT * FROM notes WHERE ticker = ? ORDER BY created_at DESC").all(String(ticker).toUpperCase());
}

export function addNote(db, { ticker, body, author = "desk", source_url = null, confidence = 0.5, created_at }) {
  const info = db.prepare("INSERT INTO notes(ticker, author, body, source_url, confidence, created_at) VALUES(?,?,?,?,?,?)")
    .run(String(ticker).toUpperCase(), author, body, source_url, clamp(Number(confidence), 0, 1), created_at);
  return db.prepare("SELECT * FROM notes WHERE id = ?").get(info.lastInsertRowid);
}

export function deleteNote(db, id) {
  return db.prepare("DELETE FROM notes WHERE id = ?").run(id).changes > 0;
}

export function watchlist(db) {
  return db.prepare("SELECT * FROM watchlist ORDER BY created_at DESC").all();
}

export function isWatched(db, ticker) {
  return Boolean(db.prepare("SELECT 1 FROM watchlist WHERE ticker = ?").get(String(ticker).toUpperCase()));
}

export function addWatch(db, ticker, note, created_at) {
  db.prepare("INSERT INTO watchlist(ticker, note, created_at) VALUES(?,?,?) ON CONFLICT(ticker) DO UPDATE SET note = excluded.note")
    .run(String(ticker).toUpperCase(), note, created_at);
}

export function removeWatch(db, ticker) {
  return db.prepare("DELETE FROM watchlist WHERE ticker = ?").run(String(ticker).toUpperCase()).changes > 0;
}

// --- Ingest universe. Tickers are data; CIK is the key. ---

export function upsertUniverse(db, { cik, ticker, name, exchange, source, sector = null }, at) {
  db.prepare(`
    INSERT INTO universe(cik, ticker, name, exchange, sector, source, added_at, refreshed_at, delisted_at)
    VALUES(?,?,?,?,?,?,?,?,NULL)
    ON CONFLICT(cik) DO UPDATE SET
      ticker = excluded.ticker,
      name = excluded.name,
      exchange = excluded.exchange,
      sector = COALESCE(excluded.sector, universe.sector),
      refreshed_at = excluded.refreshed_at,
      delisted_at = NULL,
      source = CASE WHEN universe.source = 'committed' THEN 'committed' ELSE excluded.source END`)
    .run(cik, ticker, name, exchange, sector, source, at, at);
}

export function activeUniverse(db) {
  return db.prepare("SELECT cik, ticker, name FROM universe WHERE delisted_at IS NULL ORDER BY ticker").all();
}

/** Every alias the last refresh recorded, as `{ symbol, cik }` rows. */
export function allTickerAliases(db) {
  return db.prepare("SELECT symbol, cik FROM ticker_aliases").all();
}

/** Replace the alias table whole: it is a snapshot of one exchange file, never merged across runs. */
export function replaceTickerAliases(db, rows, at) {
  db.prepare("DELETE FROM ticker_aliases").run();
  const insert = db.prepare(
    "INSERT OR REPLACE INTO ticker_aliases(symbol, cik, ticker, updated_at) VALUES(?,?,?,?)"
  );
  for (const row of rows) insert.run(row.symbol, row.cik, row.ticker, at);
}

/** The latest retained cycle before `accession`, with the raw bytes' path. */
export function priorParsedCycle(db, sourceId, accession) {
  return db.prepare(`
    SELECT accession, raw_path FROM filings_inbox
    WHERE source_id = ? AND state = 'parsed' AND accession < ? AND raw_path IS NOT NULL
    ORDER BY accession DESC LIMIT 1`).get(String(sourceId), String(accession)) ?? null;
}

/** The issuer's float, or null when the name has no issuer row or no float yet. */
export function issuerFloat(db, ticker) {
  const value = db.prepare("SELECT float_shares FROM issuers WHERE ticker = ?")
    .get(String(ticker).toUpperCase())?.float_shares;
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Active universe names whose float proxy is missing or older than the refresh window. A real float
 * with no date is stale too: the date is the cache's only age. The caller passes the refresh window
 * and clock, so this stays free of the float module's I/O.
 */
export function staleFloatTargets(db, { now = new Date(), refreshDays = 30 } = {}) {
  const cutoff = new Date(now.getTime() - refreshDays * 86_400_000).toISOString();
  return db.prepare(`
    SELECT u.cik, u.ticker, u.name
    FROM universe u
    LEFT JOIN issuers i ON i.ticker = u.ticker
    WHERE u.delisted_at IS NULL
      AND (i.ticker IS NULL OR i.float_shares <= 0 OR i.float_fetched_at IS NULL OR i.float_fetched_at < ?)
    ORDER BY u.ticker`).all(cutoff);
}

/** The only rows a price or discovery pass should touch. */
export function universeForPricing(db) {
  return activeUniverse(db);
}

export function universeByTicker(db, ticker) {
  return db.prepare("SELECT * FROM universe WHERE ticker = ? AND delisted_at IS NULL").get(String(ticker).toUpperCase()) ?? null;
}

export function universeCounts(db) {
  const row = db.prepare(`SELECT COUNT(*) AS total,
    COALESCE(SUM(delisted_at IS NULL), 0) AS active,
    COALESCE(SUM(delisted_at IS NOT NULL), 0) AS delisted FROM universe`).get();
  return { total: row.total, active: row.active, delisted: row.delisted };
}

export function delistUniverseNotIn(db, ciks, at) {
  const keep = new Set(ciks);
  const gone = db.prepare("SELECT cik, ticker FROM universe WHERE delisted_at IS NULL ORDER BY ticker")
    .all().filter((row) => !keep.has(row.cik));
  if (!gone.length) return gone;
  const marks = gone.map(() => "?").join(",");
  db.prepare(`UPDATE universe SET delisted_at = ? WHERE delisted_at IS NULL AND cik IN (${marks})`)
    .run(at, ...gone.map((row) => row.cik));
  return gone;
}

export function watchlistTickers(db) {
  return db.prepare("SELECT ticker FROM watchlist ORDER BY ticker").all().map((row) => row.ticker);
}

export function addAlert(db, { ticker, signal_id, level, title, body, created_at }) {
  return db.prepare("INSERT INTO alerts(ticker, signal_id, level, title, body, created_at) VALUES(?,?,?,?,?,?)")
    .run(ticker, signal_id, level, title, body, created_at).lastInsertRowid;
}

/**
 * Insert the one alert a (ticker, day) may have, or update that row in place. The partial unique
 * index is the guard, so a rerun that reaches this again can only ever touch the same row.
 */
export function insertAlert(db, alert) {
  return db.prepare(`
    INSERT INTO alerts(ticker, signal_id, level, title, body, created_at, day, count, source_url, amends_accession, run_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(ticker, day) WHERE day IS NOT NULL DO UPDATE SET
      signal_id = excluded.signal_id, level = excluded.level, title = excluded.title,
      body = excluded.body, count = excluded.count, source_url = excluded.source_url,
      amends_accession = COALESCE(excluded.amends_accession, alerts.amends_accession),
      run_id = COALESCE(excluded.run_id, alerts.run_id)`)
    .run(
      alert.ticker, alert.signal_id ?? null, alert.level, alert.title, alert.body,
      alert.created_at, alert.day, alert.count, alert.source_url ?? null, alert.amends_accession ?? null,
      alert.run_id ?? null
    ).lastInsertRowid;
}

const ALERT_UPDATABLE = new Set([
  "signal_id", "level", "title", "body", "count", "source_url", "amends_accession", "read_at", "run_id"
]);

export function updateAlert(db, id, fields) {
  const columns = Object.keys(fields).filter((column) => ALERT_UPDATABLE.has(column));
  if (!columns.length) return 0;
  const assignments = columns.map((column) => `${column} = ?`).join(", ");
  return db.prepare(`UPDATE alerts SET ${assignments} WHERE id = ?`)
    .run(...columns.map((column) => fields[column]), id).changes;
}

export function alertForDay(db, ticker, day) {
  return db.prepare("SELECT * FROM alerts WHERE ticker = ? AND day = ?").get(String(ticker).toUpperCase(), day) ?? null;
}

/**
 * Current, high-strength live rows across the UTC dates an ET day can overlap. Calibration backfill
 * rows are excluded: they are prior evidence, not a forward alert day.
 */
export function liveQualifyingSignals(db, ticker, days, minStrength) {
  const marks = days.map(() => "?").join(",");
  return db.prepare(`
    SELECT s.id, s.title, s.detail, s.strength, s.value_usd, s.source_url, s.accession, s.observed_at,
           s.publication_date, s.kind, s.lens, s.strength_model, s.eligibility_rule, s.price_usd,
           s.price_at_disclosure, s.price_fallback, s.actor_id, a.status AS actor_status,
           a.committee AS actor_committee, i.sector AS issuer_sector
    FROM signals s
    LEFT JOIN actors a ON a.id = s.actor_id
    LEFT JOIN issuers i ON i.ticker = s.ticker
    WHERE s.ticker = ? AND s.source = 'live'
      AND substr(${byPublicDay}, 1, 10) IN (${marks})
      AND s.strength >= ? AND s.superseded_by IS NULL AND s.withdrawn_at IS NULL
      AND s.calibration = 0
    ORDER BY s.strength DESC, COALESCE(s.value_usd, 0) DESC, s.id`)
    .all(String(ticker).toUpperCase(), ...days, minStrength);
}

/** The ticker, observation and publication pairs an accession contributed rows to, for a deletion recount. */
export function accessionAlertDays(db, accession) {
  return db.prepare(`
    SELECT DISTINCT ticker, observed_at, publication_date FROM signals
    WHERE accession = ? AND source = 'live'`).all(accession);
}

const mapAlert = (row) => {
  const dossier = `#/company/${encodeURIComponent(row.ticker)}`;
  return {
    id: row.id,
    ticker: row.ticker,
    signal_id: row.signal_id,
    level: row.level,
    title: row.title,
    body: row.body,
    created_at: row.created_at,
    read_at: row.read_at,
    day: row.day ?? (row.created_at ? String(row.created_at).slice(0, 10) : null),
    count: row.count ?? 1,
    source_url: row.source_url ?? null,
    amends_accession: row.amends_accession ?? null,
    run_id: row.run_id ?? null,
    dossier_url: dossier
  };
};

export function listAlerts(db, { unread_only = false, limit = 50 } = {}) {
  const where = unread_only ? "WHERE read_at IS NULL" : "";
  return db.prepare(`SELECT * FROM alerts ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(clamp(limit, 1, 100))
    .map(mapAlert);
}

/** The number behind the bell dot, independent of the page size the list returned. */
export function unreadAlertCount(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE read_at IS NULL").get().n;
}

export function markAlertsRead(db, { ids, all = false, at }) {
  if (all) return db.prepare("UPDATE alerts SET read_at = ? WHERE read_at IS NULL").run(at).changes;
  const list = (ids ?? []).map(Number).filter(Number.isFinite);
  if (!list.length) return 0;
  const marks = list.map(() => "?").join(",");
  return db.prepare(`UPDATE alerts SET read_at = ? WHERE id IN (${marks}) AND read_at IS NULL`).run(at, ...list).changes;
}

export function sectors(db) {
  return db.prepare("SELECT sector, COUNT(*) AS n FROM issuers GROUP BY sector ORDER BY n DESC").all();
}

export function topSignalTitle(db, ticker) {
  return db.prepare("SELECT title FROM signals WHERE ticker = ? ORDER BY strength DESC, observed_at DESC LIMIT 1").get(String(ticker).toUpperCase())?.title ?? null;
}

/** The same title for many tickers in one statement, ordered so the first hit per ticker wins. */
export function topSignalTitles(db, tickers) {
  const keys = [...new Set(tickers.map((ticker) => String(ticker).toUpperCase()))];
  if (!keys.length) return new Map();
  const rows = db.prepare(`SELECT ticker, title FROM signals
    WHERE ticker IN (${keys.map(() => "?").join(", ")})
    ORDER BY ticker, strength DESC, observed_at DESC`).all(...keys);
  const titles = new Map();
  for (const row of rows) if (!titles.has(row.ticker)) titles.set(row.ticker, row.title);
  return titles;
}

export function ingestSignal(db, signal) {
  db.prepare(`
    INSERT INTO signals(external_id, ticker, actor_id, lens, kind, direction, title, detail, strength,
      informed_at, observed_at, source_kind, source_ref, source_url, source_id, provenance_floor,
      reliability_discount, eligibility_rule, expected_move, lag_kind, excerpt, provenance_quality,
      crowding, price_at_disclosure, cluster_key, source, as_of, superseded_by, withdrawn_at, row_key,
      co_owner_json, accession, "table", row_index, asset, relationship, committee_fit, amount_low,
      amount_high, strength_model, band_cap, band_unknown, band_tiers_json, relationship_discount,
      half_life_days, publication_date, settlement_date, ratio, days_to_cover, days_to_cover_state,
      ratio_tiers_json, anticipatory,
      notification_date, document_type, plan_flag, timeliness, raw_path,
      shares, price_usd, value_usd, price_fallback, calibration, calibration_run, actor_role,
      ingest_run_id, raw_pruned_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(source_id, external_id) DO UPDATE SET
      title = excluded.title, detail = excluded.detail, strength = excluded.strength,
      crowding = excluded.crowding, price_at_disclosure = excluded.price_at_disclosure,
      shares = excluded.shares, price_usd = excluded.price_usd,
      value_usd = excluded.value_usd, price_fallback = excluded.price_fallback,
      superseded_by = excluded.superseded_by, withdrawn_at = excluded.withdrawn_at,
      row_index = excluded.row_index, asset = excluded.asset,
      relationship = excluded.relationship, committee_fit = excluded.committee_fit,
      amount_low = excluded.amount_low, amount_high = excluded.amount_high,
      strength_model = COALESCE(excluded.strength_model, signals.strength_model),
      band_cap = COALESCE(excluded.band_cap, signals.band_cap),
      band_unknown = COALESCE(excluded.band_unknown, signals.band_unknown),
      band_tiers_json = COALESCE(excluded.band_tiers_json, signals.band_tiers_json),
      relationship_discount = COALESCE(excluded.relationship_discount, signals.relationship_discount),
      half_life_days = COALESCE(excluded.half_life_days, signals.half_life_days),
      publication_date = COALESCE(excluded.publication_date, signals.publication_date),
      settlement_date = COALESCE(excluded.settlement_date, signals.settlement_date),
      ratio = COALESCE(excluded.ratio, signals.ratio),
      days_to_cover = COALESCE(excluded.days_to_cover, signals.days_to_cover),
      days_to_cover_state = COALESCE(excluded.days_to_cover_state, signals.days_to_cover_state),
      ratio_tiers_json = COALESCE(excluded.ratio_tiers_json, signals.ratio_tiers_json),
      anticipatory = MAX(signals.anticipatory, excluded.anticipatory),
      notification_date = COALESCE(excluded.notification_date, signals.notification_date),
      raw_path = COALESCE(excluded.raw_path, signals.raw_path),
      raw_pruned_at = CASE WHEN excluded.raw_path IS NOT NULL THEN NULL ELSE signals.raw_pruned_at END,
      ingest_run_id = COALESCE(excluded.ingest_run_id, signals.ingest_run_id),
      calibration = MAX(signals.calibration, excluded.calibration),
      calibration_run = COALESCE(excluded.calibration_run, signals.calibration_run),
      actor_role = COALESCE(excluded.actor_role, signals.actor_role),
      source_id = COALESCE(excluded.source_id, signals.source_id),
      provenance_floor = COALESCE(excluded.provenance_floor, signals.provenance_floor),
      reliability_discount = COALESCE(excluded.reliability_discount, signals.reliability_discount),
      eligibility_rule = COALESCE(excluded.eligibility_rule, signals.eligibility_rule),
      expected_move = COALESCE(excluded.expected_move, signals.expected_move),
      lag_kind = COALESCE(excluded.lag_kind, signals.lag_kind)`)
    .run(
      signal.external_id, signal.ticker, signal.actor_id ?? null, signal.lens, signal.kind,
      signal.direction, signal.title, signal.detail, signal.strength, signal.informed_at,
      signal.observed_at, signal.source_kind, signal.source_ref, signal.source_url,
      signal.source_id ?? "sec-form4", signal.provenance_floor ?? null, signal.reliability_discount ?? null,
      signal.eligibility_rule ?? null, signal.expected_move ?? null, signal.lag_kind ?? null,
      signal.excerpt,
      signal.provenance_quality, signal.crowding, signal.price_at_disclosure, signal.cluster_key ?? null,
      signal.source ?? "live", signal.as_of ?? null, signal.superseded_by ?? null,
      signal.withdrawn_at ?? null, signal.row_key ?? null,
      signal.co_owner_json ?? "[]", signal.accession ?? null, signal.table ?? null,
      signal.row_index ?? null, signal.asset ?? null, signal.relationship ?? null,
      signal.committee_fit ? 1 : 0, signal.amount_low ?? null, signal.amount_high ?? null,
      signal.strength_model ?? null, signal.band_cap ?? null, signal.band_unknown ?? null,
      signal.band_tiers ?? null, signal.relationship_discount ?? null,
      signal.half_life_days ?? null, signal.publication_date ?? "", signal.settlement_date ?? null,
      signal.ratio ?? null, signal.days_to_cover ?? null, signal.days_to_cover_state ?? null,
      signal.ratio_tiers ?? null, signal.anticipatory ?? 0,
      signal.notification_date ?? null,
      signal.document_type ?? null, signal.plan_flag ? 1 : 0,
      signal.timeliness ?? null, signal.raw_path ?? null, signal.shares ?? null,
      signal.price_usd ?? null, signal.value_usd ?? null, signal.price_fallback ? 1 : 0,
      signal.calibration ? 1 : 0, signal.calibration_run ?? null, signal.actor_role ?? null,
      signal.ingest_run_id ?? null, signal.raw_pruned_at ?? null
    );
}

/* ------------------------------------------------------------- filing store */

/**
 * A discovered issuer stub that never clobbers a priced row. The universe's committed broad sector
 * is copied on, so the ledger's sector benchmark is not lost to a stub's `Unknown` fallback.
 *
 * A real float proxy (and its fetched date) may be supplied: it replaces a known zero or an older
 * proxy, while a stub without one leaves a real value in place. The conflict update is therefore
 * allowed through a populated row only when it carries a real float.
 */
export function upsertIssuerStub(db, { ticker, name, cik, floatShares = 0, floatFetchedAt = null }) {
  const supplied = Number(floatShares);
  const shares = Number.isFinite(supplied) && supplied > 0 ? supplied : 0;
  db.prepare(`
    INSERT INTO issuers(ticker, name, sector, industry, cik, market_cap, float_shares, float_fetched_at,
      avg_volume, price, price_5d_ago, description)
    VALUES(?, ?, COALESCE(
        (SELECT sector FROM universe WHERE cik = ? AND sector IS NOT NULL),
        (SELECT sector FROM universe WHERE ticker = ? AND sector IS NOT NULL),
        'Unknown'),
      'Unknown', ?, 0, ?, ?, 0, 0, 0, 'Discovered from a live filing.')
    ON CONFLICT(ticker) DO UPDATE SET
      cik = excluded.cik,
      sector = CASE WHEN issuers.market_cap = 0 THEN excluded.sector ELSE issuers.sector END,
      name = CASE WHEN issuers.market_cap = 0 THEN excluded.name ELSE issuers.name END,
      float_shares = CASE WHEN excluded.float_shares > 0 THEN excluded.float_shares ELSE issuers.float_shares END,
      float_fetched_at = CASE WHEN excluded.float_shares > 0 THEN excluded.float_fetched_at ELSE issuers.float_fetched_at END
    WHERE issuers.market_cap = 0 OR excluded.float_shares > 0`)
    .run(ticker, name || ticker, cik, ticker, cik, shares, floatFetchedAt);
}

/**
 * A contract stub. Same table as an issuer so the dossier and alerts work, but no CIK, no float and
 * no shares: `subject_class` is what every equity-only path reads to leave it alone.
 */
export function upsertContractStub(db, { ticker, name, root, month, firstNoticeDay = null }) {
  const key = String(ticker).toUpperCase();
  const industry = metal(root)?.label ?? "Unknown";
  db.prepare(`
    INSERT INTO issuers(ticker, name, sector, industry, cik, market_cap, float_shares, avg_volume,
      price, price_5d_ago, description, subject_class, contract_root, contract_month,
      contract_first_notice_day)
    VALUES(?, ?, 'Futures', ?, '', 0, 0, 0, 0, 0, 'A COMEX delivery month, not an issuer.', 'contract',
      ?, ?, ?)
    ON CONFLICT(ticker) DO UPDATE SET
      subject_class = 'contract',
      contract_root = excluded.contract_root,
      contract_month = excluded.contract_month,
      contract_first_notice_day = COALESCE(excluded.contract_first_notice_day, issuers.contract_first_notice_day)`)
    .run(key, name || key, industry, String(root).toUpperCase(), String(month).toUpperCase(), firstNoticeDay);
}

export function contractStub(db, ticker) {
  return db.prepare("SELECT * FROM issuers WHERE ticker = ? AND subject_class = 'contract'")
    .get(String(ticker).toUpperCase()) ?? null;
}

/** Open interest for a root on a day, or the newest print at or before it. */
export function rootOpenInterest(db, root, day) {
  return openInterestOn(db, root, day);
}

/** One cohort observation: a category's long and short book against the report's open interest. */
export function upsertCotObservation(db, root, reportDate, category, { long, short, oi, units = null }) {
  db.prepare(`
    INSERT INTO cot_observation(root, report_date, category, long, short, oi, units)
    VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(root, report_date, category) DO UPDATE SET
      long = excluded.long, short = excluded.short, oi = excluded.oi, units = excluded.units`)
    .run(String(root).toUpperCase(), reportDate, category, Number(long), Number(short), Number(oi), units);
}

export function upsertOpenInterest(db, root, day, oi) {
  db.prepare(`INSERT INTO metal_open_interest(root, d, oi) VALUES(?,?,?)
    ON CONFLICT(root, d) DO UPDATE SET oi = excluded.oi`).run(String(root).toUpperCase(), day, Number(oi));
}

/** How many observations a root holds for a category, for the floor check. */
export function cotObservationCount(db, root) {
  return db.prepare("SELECT COUNT(*) AS n FROM cot_observation WHERE root = ?").get(String(root).toUpperCase()).n;
}

/** The report a root already holds, so a re-fetch of the same week stores nothing new. */
export function latestCotReport(db, root) {
  return db.prepare("SELECT MAX(report_date) AS d FROM cot_observation WHERE root = ?")
    .get(String(root).toUpperCase())?.d ?? null;
}

/** A category's stored shares inside the baseline window, oldest first. */
export function cotHistory(db, root, category, { since, limit = 200 } = {}) {
  const rows = db.prepare(`SELECT report_date, long, short, oi FROM cot_observation
    WHERE root = ? AND category = ? AND report_date >= ? ORDER BY report_date DESC LIMIT ?`)
    .all(String(root).toUpperCase(), category, since, limit);
  return rows.reverse().map((row) => ({ ...row }));
}

export function cotObservation(db, root, reportDate) {
  const rows = db.prepare("SELECT category, long, short, oi, units FROM cot_observation WHERE root = ? AND report_date = ?")
    .all(String(root).toUpperCase(), reportDate);
  return Object.fromEntries(rows.map((row) => [row.category, { ...row }]));
}

/** Open interest on a day, or the newest print at or before it. */
export function openInterestOn(db, root, day) {
  const row = db.prepare(`SELECT oi FROM metal_open_interest WHERE root = ? AND d <= ? ORDER BY d DESC LIMIT 1`)
    .get(String(root).toUpperCase(), day);
  return row ? Number(row.oi) : null;
}

/** The open-interest reading `weeks` reports before `day`, for the surge leg. */
export function openInterestBefore(db, root, day, weeks) {
  const row = db.prepare(`SELECT d, oi FROM metal_open_interest WHERE root = ? AND d < ?
    ORDER BY d DESC LIMIT 1 OFFSET ?`).get(String(root).toUpperCase(), day, weeks - 1);
  return row ? { d: row.d, oi: Number(row.oi) } : null;
}

/** The newest open-interest day per root, for the go-live age check. */
export function newestOpenInterest(db) {
  return db.prepare("SELECT root, MAX(d) AS d FROM metal_open_interest GROUP BY root").all().map((row) => ({ ...row }));
}

/**
 * The front contract of a root on a day: the nearest month whose delivery month has not opened yet.
 * Cohort signals are root-level, so they need one month to hang off, and the front month is the one a
 * squeeze trades.
 */
export function frontContract(db, root, onDay) {
  const rows = db.prepare(`SELECT ticker, contract_month FROM issuers
    WHERE subject_class = 'contract' AND contract_root = ?`).all(String(root).toUpperCase());
  const live = rows.map((row) => {
    const match = /^([A-Z])(\d{2})$/.exec(String(row.contract_month).toUpperCase());
    if (!match) return null;
    const month = "FGHJKMNQUVXZ".indexOf(match[1]) + 1;
    if (!month) return null;
    return { ticker: row.ticker, key: `${2000 + Number(match[2])}-${String(month).padStart(2, "0")}-01` };
  }).filter((row) => row && row.key.slice(0, 7) >= String(onDay).slice(0, 7))
    .sort((a, b) => a.key.localeCompare(b.key));
  return live[0]?.ticker ?? null;
}

/** One signal by its row key, for a source that derives rows from its own identity. */
export function signalByRowKey(db, rowKey) {
  const row = db.prepare(`${SIGNAL_SELECT} WHERE s.row_key = ?`).get(String(rowKey));
  return row ? mapSignal(row) : null;
}

/** The registered row `sessions` sessions before `day`, for the drain comparison. */
export function registeredRowBefore(db, root, day, sessions) {
  return db.prepare(`SELECT d, registered, withdrawn FROM metal_registered_stock WHERE root = ? AND d < ?
    ORDER BY d DESC LIMIT 1 OFFSET ?`).get(String(root).toUpperCase(), day, sessions - 1) ?? null;
}

/** The notice tape, one row per contract and day. The series lands before any signal derives from it. */
export function upsertDeliveryNotice(db, ticker, day, { notices, stopped }) {
  db.prepare(`
    INSERT INTO delivery_notice(ticker, d, notices, stopped) VALUES(?, ?, ?, ?)
    ON CONFLICT(ticker, d) DO UPDATE SET notices = excluded.notices, stopped = excluded.stopped`)
    .run(String(ticker).toUpperCase(), day, Number(notices), Number(stopped));
}

/** The registered and withdrawn lots, one row per root and day. The exchange reports metal, not months. */
export function upsertRegisteredStock(db, root, day, { registered, withdrawn }) {
  db.prepare(`
    INSERT INTO metal_registered_stock(root, d, registered, withdrawn) VALUES(?, ?, ?, ?)
    ON CONFLICT(root, d) DO UPDATE SET registered = excluded.registered, withdrawn = excluded.withdrawn`)
    .run(String(root).toUpperCase(), day, Number(registered), Number(withdrawn));
}

export function deliveryNotice(db, ticker, day) {
  const row = db.prepare("SELECT notices, stopped FROM delivery_notice WHERE ticker = ? AND d = ?").get(String(ticker).toUpperCase(), day);
  return row ? { notices: row.notices, stopped: row.stopped } : null;
}

export function registeredSeries(db, root, { days = 30 } = {}) {
  return db.prepare("SELECT d, registered, withdrawn FROM metal_registered_stock WHERE root = ? ORDER BY d DESC LIMIT ?")
    .all(String(root).toUpperCase(), days).map((row) => ({ ...row }));
}

export function noticeSeries(db, ticker, { days = 30 } = {}) {
  return db.prepare("SELECT d, notices, stopped FROM delivery_notice WHERE ticker = ? ORDER BY d DESC LIMIT ?")
    .all(String(ticker).toUpperCase(), days);
}

/** The contract stubs, for the desk's contract count and the FND refresh. */
/** Everything the go-live doctor asks, so the script holds no SQL of its own. */
export function doctorFacts(db) {
  const count = (sql) => db.prepare(sql).get().n;
  return {
    scans: count("SELECT COUNT(*) n FROM filings_inbox WHERE state = 'needs_ocr'"),
    mode: getMetaValue(db, "source") ?? "unknown",
    active: count("SELECT COUNT(*) n FROM universe WHERE delisted_at IS NULL"),
    aliases: count("SELECT COUNT(*) n FROM ticker_aliases"),
    structural: count("SELECT COUNT(*) n FROM signals WHERE lens = 'positioning'"),
    undated: count("SELECT COUNT(*) n FROM signals WHERE lens = 'positioning' AND COALESCE(publication_date, '') = ''"),
    floated: count(`SELECT COUNT(*) n FROM issuers WHERE float_shares > 0
      AND ticker IN (SELECT ticker FROM universe WHERE delisted_at IS NULL)`),
    queued: count("SELECT COUNT(*) n FROM identity_queue"),
    contracts: contractHealth(db),
    lastRun: db.prepare("SELECT status, started_at FROM ingest_runs ORDER BY id DESC LIMIT 1").get() ?? null
  };
}

/** Everything the go-live doctor asks about the futures desk, in one read. */
export function contractHealth(db) {
  const contracts = db.prepare(`SELECT ticker, contract_root, contract_first_notice_day
    FROM issuers WHERE subject_class = 'contract' ORDER BY ticker`).all();
  const newestByRoot = db.prepare("SELECT root, MAX(d) AS d FROM metal_registered_stock GROUP BY root").all();
  const stocked = new Set(db.prepare("SELECT DISTINCT root FROM metal_registered_stock").all().map((row) => row.root));
  const priced = new Set(db.prepare("SELECT DISTINCT root FROM metal_open_interest").all().map((row) => row.root));
  const newestOi = db.prepare("SELECT root, MAX(d) AS d FROM metal_open_interest GROUP BY root").all();
  const newestReport = db.prepare("SELECT MAX(report_date) AS d FROM cot_observation").get()?.d ?? null;
  const marketsSeen = newestReport
    ? db.prepare("SELECT DISTINCT root FROM cot_observation WHERE report_date = ?").all(newestReport).map((row) => row.root)
    : [];
  return { contracts, newestByRoot, stocked, priced, newestOi, newestReport, marketsSeen };
}

export function upsertActor(db, {
  id, name, role, org, kind = "insider", status = "resolved", chamber = null, state = null,
  district = null, bioguideId = null, committee = null, queueReason = null, resolvedAt = null
}) {
  db.prepare(`
    INSERT INTO actors(id, name, kind, role, org, alpha, hit_rate, sample_size, bio, status, chamber,
      state, district, bioguide_id, committee, queue_reason, resolved_at)
    VALUES(?, ?, ?, ?, ?, 0.5, 0.5, 0, 'Reporting owner from a live filing.', ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name, role = excluded.role, org = excluded.org, status = excluded.status,
      chamber = COALESCE(excluded.chamber, actors.chamber),
      state = COALESCE(excluded.state, actors.state),
      district = COALESCE(excluded.district, actors.district),
      bioguide_id = COALESCE(excluded.bioguide_id, actors.bioguide_id),
      committee = COALESCE(excluded.committee, actors.committee),
      queue_reason = COALESCE(excluded.queue_reason, actors.queue_reason),
      resolved_at = COALESCE(excluded.resolved_at, actors.resolved_at)`)
    .run(id, name, kind, role, org ?? null, status, chamber, state, district, bioguideId, committee,
      queueReason, resolvedAt);
}

export function upsertActorRole(db, { actorCik, issuerCik, role, at }) {
  db.prepare(`
    INSERT INTO actor_roles(actor_cik, issuer_cik, role, first_seen_at, last_seen_at)
    VALUES(?, ?, ?, ?, ?)
    ON CONFLICT(actor_cik, issuer_cik, role) DO UPDATE SET last_seen_at = excluded.last_seen_at`)
    .run(actorCik, issuerCik, role, at, at);
}

export function upsertInboxRow(db, filing, state, extra = {}) {
  db.prepare(`
    INSERT INTO filings_inbox(source_id, accession, cik, subject, ticker, form_type, filed_at, fetched_at,
      state, provenance_floor, reject_reason, note, raw_path, raw_sha256, document_url, period_of_report,
      original_submission_date, deleted_at, amendment_of, ocr_confidence)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source_id, accession) DO UPDATE SET
      cik = COALESCE(excluded.cik, filings_inbox.cik),
      subject = COALESCE(excluded.subject, filings_inbox.subject),
      ticker = COALESCE(excluded.ticker, filings_inbox.ticker),
      form_type = excluded.form_type, filed_at = COALESCE(excluded.filed_at, filings_inbox.filed_at),
      state = CASE
        WHEN excluded.state = 'parsed' AND filings_inbox.superseded_by IS NOT NULL
        THEN 'superseded' ELSE excluded.state END,
      reject_reason = excluded.reject_reason, note = excluded.note,
      raw_path = COALESCE(excluded.raw_path, filings_inbox.raw_path),
      raw_sha256 = COALESCE(excluded.raw_sha256, filings_inbox.raw_sha256),
      raw_pruned_at = CASE WHEN excluded.raw_path IS NOT NULL THEN NULL ELSE filings_inbox.raw_pruned_at END,
      document_url = COALESCE(excluded.document_url, filings_inbox.document_url),
      period_of_report = COALESCE(excluded.period_of_report, filings_inbox.period_of_report),
      original_submission_date = COALESCE(excluded.original_submission_date, filings_inbox.original_submission_date),
      deleted_at = excluded.deleted_at,
      provenance_floor = COALESCE(excluded.provenance_floor, filings_inbox.provenance_floor),
      amendment_of = COALESCE(excluded.amendment_of, filings_inbox.amendment_of),
      ocr_confidence = COALESCE(excluded.ocr_confidence, filings_inbox.ocr_confidence)`)
    .run(
      filing.sourceId ?? "sec-form4", filing.accession, filing.cik ?? null, filing.subject ?? null,
      filing.ticker ?? null, filing.formType ?? "4", filing.filedAt ?? null, filing.fetchedAt, state,
      filing.provenanceFloor ?? null, extra.rejectReason ?? null, extra.note ?? null,
      filing.rawPath ?? null, filing.rawSha256 ?? null, filing.sourceUrl ?? null, extra.periodOfReport ?? null,
      extra.originalSubmissionDate ?? null, extra.deletedAt ?? null, extra.amendmentOf ?? null,
      extra.ocrConfidence ?? null
    );
}

export function setInboxTicker(db, accession, ticker, sourceId = null) {
  if (sourceId) {
    db.prepare("UPDATE filings_inbox SET ticker = ? WHERE source_id = ? AND accession = ?").run(ticker, sourceId, accession);
  } else {
    db.prepare("UPDATE filings_inbox SET ticker = ? WHERE accession = ?").run(ticker, accession);
  }
}

export function filingRows(db, { state, ticker, limit = 50, offset = 0 }) {
  const where = [];
  const params = [];
  if (state) { where.push("state = ?"); params.push(state); }
  if (ticker) { where.push("ticker = ?"); params.push(String(ticker).toUpperCase()); }
  return db.prepare(`
    SELECT * FROM filings_inbox ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY fetched_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset);
}

export function filingStateCounts(db) {
  const counts = { fetched: 0, parsed: 0, needs_ocr: 0, rejected: 0, superseded: 0, deleted: 0 };
  for (const row of db.prepare("SELECT state, COUNT(*) AS n FROM filings_inbox GROUP BY state").all()) {
    if (row.state in counts) counts[row.state] = row.n;
  }
  return counts;
}

/* --------------------------------------------------------------- members */

/** The current House member list, minimal rows only. */
export function memberRows(db) {
  return db.prepare("SELECT * FROM members WHERE chamber = 'House' ORDER BY last_name, first_name").all();
}

/** Every stored member, House or Senate, for identity matching. */
export function allMemberRows(db) {
  return db.prepare("SELECT * FROM members ORDER BY last_name, first_name").all();
}

/** One member by bioguide id, for a manual resolution. */
export function memberByBioguide(db, bioguideId) {
  return db.prepare("SELECT * FROM members WHERE bioguide_id = ?").get(String(bioguideId)) ?? null;
}

/** Official assignments for one member, with the committee name when the list published it. */
export function memberCommittees(db, bioguideId) {
  return db.prepare(`
    SELECT mc.comcode, mc.rank, c.name
    FROM member_committees mc LEFT JOIN committees c ON c.comcode = mc.comcode
    WHERE mc.bioguide_id = ? ORDER BY mc.comcode`).all(String(bioguideId));
}

/** A name search for the queue's member picker; exact-ish prefix on either name part. */
export function searchMembers(db, q, limit = 20) {
  const needle = `%${String(q ?? "").trim().toLowerCase()}%`;
  return db.prepare(`
    SELECT * FROM members
    WHERE lower(last_name) LIKE ? OR lower(first_name) LIKE ? OR lower(name) LIKE ?
    ORDER BY last_name, first_name LIMIT ?`).all(needle, needle, needle, clamp(limit, 1, 50));
}

/** Replace the member list with one official snapshot; the caller owns the transaction. */
export function replaceMembers(db, members, { at }) {
  db.prepare("DELETE FROM members").run();
  db.prepare("DELETE FROM member_committees").run();
  db.prepare("DELETE FROM committees").run();
  const insert = db.prepare(`
    INSERT INTO members(bioguide_id, first_name, last_name, name, suffix, state, district,
      state_district, chamber, party, committees, updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
  const assignment = db.prepare(`
    INSERT INTO member_committees(bioguide_id, comcode, rank, subcommittee_json, updated_at)
    VALUES(?,?,?,?,?)`);
  const committee = db.prepare(`
    INSERT INTO committees(comcode, name, updated_at) VALUES(?,?,?)
    ON CONFLICT(comcode) DO UPDATE SET name = COALESCE(excluded.name, committees.name), updated_at = excluded.updated_at`);
  for (const member of members) {
    const committees = member.committees ?? [];
    insert.run(
      member.bioguideId, member.firstName, member.lastName, member.name, member.suffix ?? null,
      member.state, member.district, member.stateDistrict, member.chamber, member.party ?? null,
      JSON.stringify(committees), at
    );
    for (const entry of committees) {
      assignment.run(member.bioguideId, entry.comcode, entry.rank ?? null, JSON.stringify(entry.subcommittees ?? []), at);
      committee.run(entry.comcode, entry.name ?? null, at);
    }
  }
}

/* --------------------------------------------------------------- identity queue */

/** Keep one review row per source document; a rerun refreshes its evidence, never reopens it. */
export function upsertIdentityQueue(db, {
  sourceId, accession, actorId, reason, identityKey = null, filer, candidates = [], note, at
}) {
  db.prepare(`
    INSERT INTO identity_queue(source_id, accession, actor_id, reason, identity_key, filer_json, candidates_json, note, created_at)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(source_id, accession) DO UPDATE SET
      actor_id = excluded.actor_id, reason = excluded.reason, identity_key = excluded.identity_key,
      filer_json = excluded.filer_json,
      candidates_json = excluded.candidates_json, note = excluded.note`)
    .run(String(sourceId), String(accession), actorId, reason, identityKey, JSON.stringify(filer ?? {}),
      JSON.stringify(candidates), note ?? null, at);
}

/** The open review queue, newest first, with only the fields an operator needs. */
export function identityQueue(db, { state = "open", limit = 100, offset = 0 } = {}) {
  const rows = db.prepare(`
    SELECT q.*, a.name AS actor_name, a.status AS actor_status, i.document_url, i.form_type
    FROM identity_queue q
    LEFT JOIN actors a ON a.id = q.actor_id
    LEFT JOIN filings_inbox i ON i.source_id = q.source_id AND i.accession = q.accession
    ${state ? "WHERE q.state = ?" : ""}
    ORDER BY q.created_at DESC, q.id DESC LIMIT ? OFFSET ?`)
    .all(...(state ? [state] : []), clamp(limit, 1, 200), offset);
  return rows.map((row) => ({
    ...row,
    filer: JSON.parse(row.filer_json || "{}"),
    candidates: JSON.parse(row.candidates_json || "[]")
  }));
}

export function identityQueueCount(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM identity_queue WHERE state = 'open'").get().n;
}

export function identityQueueRow(db, id) {
  return db.prepare("SELECT * FROM identity_queue WHERE id = ?").get(Number(id)) ?? null;
}

/** The member actor a previous manual resolution pinned to this filer key, if any. */
export function identityAlias(db, identityKey) {
  return db.prepare("SELECT * FROM identity_aliases WHERE identity_key = ?").get(String(identityKey)) ?? null;
}

export function upsertIdentityAlias(db, { identityKey, actorId, bioguideId, at }) {
  db.prepare(`
    INSERT INTO identity_aliases(identity_key, actor_id, bioguide_id, created_at)
    VALUES(?,?,?,?)
    ON CONFLICT(identity_key) DO UPDATE SET actor_id = excluded.actor_id,
      bioguide_id = excluded.bioguide_id, created_at = excluded.created_at`)
    .run(String(identityKey), actorId, String(bioguideId), at);
}

/** The open rows one unresolved actor still holds. */
export function openIdentityQueueForActor(db, actorId) {
  return db.prepare("SELECT * FROM identity_queue WHERE actor_id = ? AND state = 'open'").all(actorId);
}

/**
 * Promote an unresolved actor onto the official member actor. Every stored signal moves with it,
 * the queue rows close against the new actor and the old placeholder is removed. Returns null when
 * the actor or the member is unknown.
 */
export function promoteActorToMember(db, { actorId, member, at, note = null }) {
  const actor = db.prepare("SELECT * FROM actors WHERE id = ?").get(actorId);
  if (!actor) return null;
  if (actor.status !== "unresolved") return { conflict: "actor_resolved", actor };
  if (!member) return { conflict: "member_unknown" };

  const targetId = `bioguide:${member.bioguide_id}`;
  const committees = memberCommittees(db, member.bioguide_id).map((entry) => entry.comcode).join(",");
  const role = member.chamber === "Senate" ? "Senator" : "Representative";
  const existing = db.prepare("SELECT * FROM actors WHERE id = ?").get(targetId);
  if (existing) {
    db.prepare(`UPDATE actors SET status = 'resolved', role = ?, chamber = ?, state = ?, district = ?,
      bioguide_id = ?, committee = COALESCE(?, committee), resolved_at = ?, queue_reason = NULL
      WHERE id = ?`)
      .run(role, member.chamber, member.state, member.district, member.bioguide_id, committees || null, at, targetId);
  } else {
    db.prepare(`INSERT INTO actors(id, name, kind, role, org, alpha, hit_rate, sample_size, bio, status,
      chamber, state, district, bioguide_id, committee, resolved_at)
      VALUES(?, ?, 'politician', ?, ?, 0.5, 0.5, 0, 'Member identity resolved from the official House list.',
        'resolved', ?, ?, ?, ?, ?, ?)`)
      .run(targetId, member.name, role, member.chamber, member.chamber, member.state, member.district,
        member.bioguide_id, committees || null, at);
  }

  const signals = db.prepare("UPDATE signals SET actor_id = ? WHERE actor_id = ?").run(targetId, actorId).changes;
  // Pin the filer key so later index evidence resolves instead of reopening a placeholder.
  const keys = db.prepare("SELECT identity_key FROM identity_queue WHERE actor_id = ? AND state = 'open'")
    .all(actorId).map((row) => row.identity_key).filter(Boolean);
  for (const key of keys) {
    upsertIdentityAlias(db, { identityKey: key, actorId: targetId, bioguideId: member.bioguide_id, at });
  }
  const queued = db.prepare(`
    UPDATE identity_queue SET actor_id = ?, state = 'resolved', resolved_at = ?,
      resolved_bioguide_id = ?, note = COALESCE(?, note)
    WHERE actor_id = ? AND state = 'open'`)
    .run(targetId, at, member.bioguide_id, note, actorId).changes;
  db.prepare("DELETE FROM actors WHERE id = ?").run(actorId);
  return { actorId: targetId, signals_reassigned: Number(signals), queue_rows: Number(queued) };
}

/* ----------------------------------------------------------------- ingest */

/**
 * The issuer set a discovery pass may poll: the active universe plus watched names, including a
 * watched name that has since delisted. CIK is the key, so a ticker appears once.
 */
export function ingestUniverse(db) {
  return db.prepare(`
    SELECT u.cik, u.ticker, u.name FROM universe u
    WHERE u.delisted_at IS NULL OR u.ticker IN (SELECT ticker FROM watchlist)
    ORDER BY u.ticker`).all();
}

/** One source cursor by subject. `subject` is a reporting CIK for EDGAR, any stable key otherwise. */
export function sourceCursor(db, sourceId, subject) {
  return db.prepare("SELECT * FROM ingest_cursors WHERE source_id = ? AND cik = ?")
    .get(String(sourceId), String(subject)) ?? null;
}

/** One more OCR attempt on a scan. */
export function bumpOcrAttempts(db, accession, sourceId = null) {
  const where = sourceId ? "accession = ? AND source_id = ?" : "accession = ?";
  const args = sourceId ? [accession, sourceId] : [accession];
  db.prepare(`UPDATE filings_inbox SET ocr_attempts = COALESCE(ocr_attempts, 0) + 1 WHERE ${where}`).run(...args);
}

/** The scans waiting for OCR, oldest first, under the attempt budget. */
export function ocrQueue(db, { limit = 10, maxAttempts = 2, sourceId = "house-ptr" } = {}) {
  return db.prepare(`SELECT accession, ocr_attempts AS attempts FROM filings_inbox
    WHERE state = 'needs_ocr' AND source_id = ? AND ocr_attempts < ?
    ORDER BY fetched_at LIMIT ?`).all(sourceId, maxAttempts, limit).map((row) => ({ ...row }));
}

/** Give a document its attempts back, so `--force` retries what the budget already spent. */
export function resetOcrAttempts(db, accession, sourceId = "house-ptr") {
  db.prepare("UPDATE filings_inbox SET ocr_attempts = 0 WHERE accession = ? AND source_id = ?").run(accession, sourceId);
}

/** Advance a source cursor forward only; a late older acceptance never winds it back. */
export function advanceSourceCursor(db, sourceId, subject, { externalId, accepted_at, at }) {
  db.prepare(`
    INSERT INTO ingest_cursors(source_id, cik, last_accession, last_acceptance_at, updated_at)
    VALUES(?,?,?,?,?)
    ON CONFLICT(source_id, cik) DO UPDATE SET
      last_accession = CASE
        WHEN ingest_cursors.last_acceptance_at IS NULL OR excluded.last_acceptance_at >= ingest_cursors.last_acceptance_at
        THEN excluded.last_accession ELSE ingest_cursors.last_accession END,
      last_acceptance_at = MAX(COALESCE(ingest_cursors.last_acceptance_at, excluded.last_acceptance_at), excluded.last_acceptance_at),
      updated_at = excluded.updated_at`)
    .run(String(sourceId), String(subject), externalId, accepted_at, at);
}

/** The EDGAR Form 4 cursor for a CIK; the default source keeps its historical call shape. */
export function ingestCursor(db, cik) {
  return sourceCursor(db, "sec-form4", cik);
}

export function advanceIngestCursor(db, cik, { accession, accepted_at, at }) {
  return advanceSourceCursor(db, "sec-form4", cik, { externalId: accession, accepted_at, at });
}

/** One inbox row by accession, scoped to a source when one is given. */
export function inboxRow(db, accession, sourceId = null) {
  return (sourceId
    ? db.prepare("SELECT * FROM filings_inbox WHERE source_id = ? AND accession = ?").get(sourceId, accession)
    : db.prepare("SELECT * FROM filings_inbox WHERE accession = ? ORDER BY id LIMIT 1").get(accession)) ?? null;
}

export function inboxState(db, accession, sourceId = null) {
  return inboxRow(db, accession, sourceId)?.state ?? null;
}

/**
 * Re-open one rejected filing for a retry and rewind its subject cursor to the catch-up floor.
 * The next run rediscovery must offer the accession again, which the seven-day window bounds.
 * The source and the cursor subject come from the row, so no CIK is assumed.
 * Returns the row that was reopened, or null when it was not a rejection.
 */
export function retryRejectedFiling(db, accession, { at, note, sourceId = null }) {
  const row = inboxRow(db, accession, sourceId);
  // A scan is reopened too: the OCR pass is the second attempt it was stored waiting for.
  if (!row || (row.state !== "rejected" && row.state !== "needs_ocr")) return null;
  db.prepare("UPDATE filings_inbox SET state = 'fetched', reject_reason = NULL, note = ? WHERE id = ?")
    .run(note, row.id);
  const subject = row.subject ?? row.cik;
  if (subject) {
    db.prepare("DELETE FROM ingest_cursors WHERE source_id = ? AND cik = ?")
      .run(row.source_id ?? "sec-form4", subject);
  }
  return { ...row, retried_at: at };
}

/* --------------------------------------------------------------- amendments */

/**
 * The filings a 4/A may supersede: same issuer, period, owner set and original submission date.
 * A chain of earlier 4/As is included so a second amendment never leaves the first one counting.
 */
export function amendmentCandidates(db, { cik, periodOfReport, originalSubmissionDate, excludeAccession }) {
  if (!periodOfReport || !originalSubmissionDate) return [];
  const date = String(originalSubmissionDate).slice(0, 10);
  return db.prepare(`
    SELECT f.accession, f.form_type, f.filed_at FROM filings_inbox f
    WHERE f.cik = ? AND f.accession <> ? AND f.period_of_report = ?
      AND f.state IN ('parsed','superseded','deleted')
      AND ((f.form_type = '4' AND substr(f.filed_at, 1, 10) = ?)
        OR (f.form_type = '4/A' AND f.original_submission_date = ?))
    ORDER BY f.filed_at, f.accession`).all(String(cik), excludeAccession, periodOfReport, date, date);
}

/**
 * Prior House accessions whose rows are restated by an incoming amendment. House PDFs carry no
 * original Filing ID, so the match is the filer plus an overlapping (asset, trade date, direction)
 * row; a superseded accession stays a candidate so a second amendment extends the chain.
 */
export function houseAmendmentCandidates(db, { sourceId, actorId, rows, excludeAccession }) {
  if (!sourceId || !actorId || !rows?.length) return [];
  const tuples = rows.map(() => "(s.asset = ? AND s.informed_at = ? AND s.direction = ?)").join(" OR ");
  const params = rows.flatMap((row) => [row.asset, row.trade_date, row.direction]);
  return db.prepare(`
    SELECT DISTINCT f.accession, f.filed_at, f.superseded_by FROM signals s
    JOIN filings_inbox f ON f.source_id = s.source_id AND f.accession = s.accession
    WHERE s.source_id = ? AND s.actor_id = ? AND f.accession <> ?
      AND f.state IN ('parsed','superseded') AND (${tuples})
    ORDER BY f.filed_at, f.accession`).all(sourceId, actorId, excludeAccession, ...params);
}

/** The reporting-owner CIK set recorded on an accession's rows; the lead actor ids are padded. */
export function accessionOwnerCiks(db, accession) {
  const owners = new Set();
  for (const row of db.prepare("SELECT actor_id, co_owner_json FROM signals WHERE accession = ?").all(accession)) {
    if (row.actor_id?.startsWith("owner:")) owners.add(row.actor_id.slice("owner:".length));
    for (const co of JSON.parse(row.co_owner_json || "[]")) if (co?.cik) owners.add(co.cik);
  }
  return owners;
}

/** Row content used to tell a restated row from a withdrawn one; accession and index may shift. */
export function accessionRowContent(db, accession) {
  return db.prepare(`SELECT "table", kind, informed_at, shares FROM signals WHERE accession = ? ORDER BY row_index`).all(accession);
}

/**
 * Put a document back at the head of its amendment chain: its rows and inbox row stop pointing at a
 * superseder. A document that was deleted stays `deleted`; only a `superseded` state is restored.
 */
export function restoreAccession(db, accession, sourceId = null) {
  const signalWhere = sourceId ? "source_id = ? AND accession = ?" : "accession = ?";
  const signalParams = sourceId ? [sourceId, accession] : [accession];
  db.prepare(`UPDATE signals SET superseded_by = NULL
    WHERE ${signalWhere} AND superseded_by IS NOT NULL`).run(...signalParams);
  const where = sourceId ? "source_id = ? AND accession = ?" : "accession = ?";
  const params = sourceId ? [sourceId, accession] : [accession];
  db.prepare(`UPDATE filings_inbox SET superseded_by = NULL,
      state = CASE WHEN state = 'superseded' THEN 'parsed' ELSE state END
    WHERE ${where}`).run(...params);
}

/** Date the inbox row of an older document that arrived after a newer one. */
export function setInboxSupersededBy(db, accession, supersededBy, sourceId = null) {
  const where = sourceId ? "source_id = ? AND accession = ?" : "accession = ?";
  const params = sourceId ? [supersededBy, sourceId, accession] : [supersededBy, accession];
  db.prepare(`UPDATE filings_inbox SET superseded_by = ?, state = 'superseded' WHERE ${where}`).run(...params);
}

export function supersedeAccession(db, { accession, supersededBy, note, at, sourceId = null }) {
  const signalWhere = sourceId ? "source_id = ? AND accession = ?" : "accession = ?";
  const signalParams = sourceId ? [supersededBy, sourceId, accession, supersededBy] : [supersededBy, accession, supersededBy];
  const changed = db.prepare(`
    UPDATE signals SET superseded_by = ?, withdrawn_at = NULL
    WHERE ${signalWhere} AND COALESCE(superseded_by, '') <> ?`).run(...signalParams).changes;
  const where = sourceId ? "source_id = ? AND accession = ?" : "accession = ?";
  const params = sourceId ? [supersededBy, note ?? null, sourceId, accession] : [supersededBy, note ?? null, accession];
  db.prepare(`
    UPDATE filings_inbox SET state = 'superseded', superseded_by = ?, reject_reason = NULL,
      note = COALESCE(?, note), deleted_at = NULL
    WHERE ${where}`).run(...params);
  return changed;
}

/** A tolerated post-acceptance deletion: the accession stays visible, its rows leave the index. */
export function markAccessionDeleted(db, { accession, note, at, sourceId = null }) {
  const signalWhere = sourceId ? "source_id = ? AND accession = ?" : "accession = ?";
  const signalParams = sourceId ? [at, sourceId, accession] : [at, accession];
  const withdrawn = db.prepare(`
    UPDATE signals SET withdrawn_at = ?
    WHERE ${signalWhere} AND superseded_by IS NULL AND withdrawn_at IS NULL`).run(...signalParams).changes;
  const where = sourceId ? "source_id = ? AND accession = ?" : "accession = ?";
  const params = sourceId ? [note, at, sourceId, accession] : [note, at, accession];
  db.prepare(`
    UPDATE filings_inbox SET state = 'deleted', reject_reason = NULL, note = ?,
      deleted_at = ?
    WHERE ${where}`).run(...params);
  return withdrawn;
}

const mapRun = (row) => ({
  id: row.id,
  started_at: row.started_at,
  finished_at: row.finished_at,
  status: row.status,
  trigger: row.trigger,
  dry_run: Boolean(row.dry_run),
  issuers_polled: row.issuers_polled,
  filings_fetched: row.filings_fetched,
  signals_stored: row.signals_stored,
  rejects: row.rejects,
  error: row.error,
  stages: parseStages(row.stages_json)
});

const parseStages = (json) => {
  if (!json) return {};
  try { return JSON.parse(json); } catch { return {}; }
};

export function startIngestRun(db, { at, trigger, dryRun = false }) {
  return db.prepare("INSERT INTO ingest_runs(started_at, status, trigger, dry_run) VALUES(?, 'running', ?, ?)")
    .run(at, trigger, dryRun ? 1 : 0).lastInsertRowid;
}

export function finishIngestRun(db, id, { at, status, issuersPolled = 0, fetched = 0, stored = 0, rejects = 0, error = null, stages = null }) {
  db.prepare(`
    UPDATE ingest_runs SET finished_at = ?, status = ?, issuers_polled = ?, filings_fetched = ?,
      signals_stored = ?, rejects = ?, error = ?, stages_json = ? WHERE id = ?`)
    .run(at, status, issuersPolled, fetched, stored, rejects, error, stages ? JSON.stringify(stages) : null, id);
}

export function latestIngestRun(db, statuses = null) {
  const row = statuses?.length
    ? db.prepare(`SELECT * FROM ingest_runs WHERE status IN (${statuses.map(() => "?").join(",")}) ORDER BY started_at DESC, id DESC LIMIT 1`).get(...statuses)
    : db.prepare("SELECT * FROM ingest_runs ORDER BY started_at DESC, id DESC LIMIT 1").get();
  return row ? mapRun(row) : null;
}

/**
 * The newest ingest run that stored a current live row for this ticker. A brief cites this so an
 * agent can date the evidence to a run and see whether that run finished cleanly.
 */
export function latestRunForTicker(db, ticker) {
  const row = db.prepare(`
    SELECT r.id, r.status, r.started_at, r.finished_at, r.error
    FROM signals s JOIN ingest_runs r ON r.id = s.ingest_run_id
    WHERE s.ticker = ? AND s.source = 'live'
    ORDER BY r.started_at DESC, r.id DESC LIMIT 1`).get(String(ticker).toUpperCase());
  return row ?? null;
}

export function recentIngestErrors(db, limit = 5) {  return db.prepare(`
    SELECT id, started_at, finished_at, status, error FROM ingest_runs
    WHERE error IS NOT NULL AND status IN ('partial','failed') AND COALESCE(dry_run, 0) = 0
    ORDER BY started_at DESC, id DESC LIMIT ?`).all(clamp(limit, 1, 50));
}

/**
 * The recent runs with their stage map, for per-source health. A source's health is read back from
 * its own `source:<id>` stage, so the status payload can separate an EDGAR failure from a House one
 * without a second run table.
 */
export function recentRunStages(db, limit = 100) {
  return db.prepare(`
    SELECT id, started_at, finished_at, status, error, stages_json FROM ingest_runs
    WHERE COALESCE(dry_run, 0) = 0 ORDER BY started_at DESC, id DESC LIMIT ?`).all(clamp(limit, 1, 200))
    .map((row) => ({
      id: row.id,
      started_at: row.started_at,
      finished_at: row.finished_at,
      status: row.status,
      error: row.error,
      stages: parseStages(row.stages_json)
    }));
}

export function ingestRunCounts(db) {
  const counts = { running: 0, ok: 0, partial: 0, failed: 0, skipped: 0 };
  for (const row of db.prepare("SELECT status, COUNT(*) AS n FROM ingest_runs GROUP BY status").all()) {
    if (row.status in counts) counts[row.status] = row.n;
  }
  return counts;
}

export function countLiveSignals(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM signals WHERE source = 'live'").get().n;
}

/* ------------------------------------------------------------- backfill */

/**
 * The issuer set a calibration backfill walks: every resolved universe row, active or delisted.
 * Including delisted names is the point; the nightly pass alone sees only the active file.
 */
export function backfillUniverse(db) {
  return db.prepare("SELECT cik, ticker, name, delisted_at FROM universe ORDER BY ticker").all();
}

export function backfillProgress(db, cik, sourceId = "sec-form4") {
  return db.prepare("SELECT * FROM backfill_progress WHERE source_id = ? AND cik = ?")
    .get(String(sourceId), String(cik)) ?? null;
}

export function startBackfillIssuer(db, cik, at, sourceId = "sec-form4") {
  db.prepare(`
    INSERT INTO backfill_progress(source_id, cik, started_at, updated_at) VALUES(?,?,?,?)
    ON CONFLICT(source_id, cik) DO UPDATE SET started_at = COALESCE(backfill_progress.started_at, excluded.started_at),
      updated_at = excluded.updated_at, finished_at = NULL`)
    .run(String(sourceId), String(cik), at, at);
}

/** Record a completed page and its counters; this is the resume point. */
export function advanceBackfillPage(db, cik, { at, seen = 0, fetched = 0, stored = 0, rejects = 0, deletions = 0 }, sourceId = "sec-form4") {
  db.prepare(`
    UPDATE backfill_progress SET pages_done = pages_done + 1,
      filings_seen = filings_seen + ?, filings_fetched = filings_fetched + ?,
      signals_stored = signals_stored + ?, rejects = rejects + ?, deletions = deletions + ?,
      updated_at = ? WHERE source_id = ? AND cik = ?`)
    .run(seen, fetched, stored, rejects, deletions, at, String(sourceId), String(cik));
}

export function finishBackfillIssuer(db, cik, at, sourceId = "sec-form4") {
  db.prepare("UPDATE backfill_progress SET finished_at = ?, updated_at = ? WHERE source_id = ? AND cik = ?")
    .run(at, at, String(sourceId), String(cik));
}

export function resetBackfillProgress(db) {
  return db.prepare("DELETE FROM backfill_progress").run().changes;
}

export function backfillCoverage(db) {
  const issuers = db.prepare(`SELECT COUNT(*) AS total,
    COALESCE(SUM(finished_at IS NOT NULL), 0) AS finished FROM backfill_progress`).get();
  const signals = db.prepare(`
    SELECT COUNT(*) AS calibration,
      COALESCE(SUM(price_usd IS NOT NULL AND price_usd > 0), 0) AS priced
    FROM signals WHERE calibration = 1`).get();
  return {
    issuers: issuers.total,
    issuers_finished: issuers.finished,
    calibration_signals: signals.calibration,
    priced_signals: signals.priced
  };
}

/** Price state of an accession's still-current rows, for the backfill's priced/unpriced counters. */
export function accessionPriceCounts(db, accession) {
  const row = db.prepare(`
    SELECT COALESCE(SUM(s.price_usd IS NOT NULL AND s.price_usd > 0), 0) AS priced,
           COALESCE(SUM(s.price_usd IS NULL OR s.price_usd <= 0), 0) AS unpriced
    FROM signals s WHERE s.accession = ? AND ${CURRENT_SIGNAL}`).get(String(accession));
  return { priced: row.priced, unpriced: row.unpriced };
}

/* --------------------------------------------------------- backfill runs */

const mapBackfillRun = (row) => ({
  id: row.id,
  started_at: row.started_at,
  finished_at: row.finished_at,
  status: row.status,
  dry_run: Boolean(row.dry_run),
  trigger: row.trigger,
  window_from: row.window_from,
  window_to: row.window_to,
  issuers_total: row.issuers_total,
  issuers_done: row.issuers_done,
  filings_seen: row.filings_seen,
  filings_fetched: row.filings_fetched,
  signals_stored: row.signals_stored,
  rejects: row.rejects,
  deletions: row.deletions,
  priced: row.priced,
  unpriced: row.unpriced,
  evaluated: row.evaluated,
  pending: row.pending,
  error: row.error
});

export function startBackfillRun(db, { at, window, dryRun = false, trigger = "manual" }) {
  return db.prepare(`
    INSERT INTO backfill_runs(started_at, status, dry_run, trigger, window_from, window_to)
    VALUES(?, 'running', ?, ?, ?, ?)`)
    .run(at, dryRun ? 1 : 0, trigger, window.from, window.to).lastInsertRowid;
}

export function finishBackfillRun(db, id, counts) {
  db.prepare(`
    UPDATE backfill_runs SET finished_at = ?, status = ?, issuers_total = ?, issuers_done = ?,
      filings_seen = ?, filings_fetched = ?, signals_stored = ?, rejects = ?, deletions = ?,
      priced = ?, unpriced = ?, evaluated = ?, pending = ?, error = ? WHERE id = ?`)
    .run(
      counts.at, counts.status, counts.issuersTotal ?? 0, counts.issuersDone ?? 0,
      counts.seen ?? 0, counts.fetched ?? 0, counts.stored ?? 0, counts.rejects ?? 0,
      counts.deletions ?? 0, counts.priced ?? 0, counts.unpriced ?? 0,
      counts.evaluated ?? 0, counts.pending ?? 0, counts.error ?? null, id
    );
}

export function latestBackfillRun(db, statuses = null) {
  const row = statuses?.length
    ? db.prepare(`SELECT * FROM backfill_runs WHERE status IN (${statuses.map(() => "?").join(",")}) ORDER BY started_at DESC, id DESC LIMIT 1`).get(...statuses)
    : db.prepare("SELECT * FROM backfill_runs ORDER BY started_at DESC, id DESC LIMIT 1").get();
  return row ? mapBackfillRun(row) : null;
}

export function backfillRunCounts(db) {
  const counts = { running: 0, ok: 0, partial: 0, failed: 0, skipped: 0 };
  for (const row of db.prepare("SELECT status, COUNT(*) AS n FROM backfill_runs GROUP BY status").all()) {
    if (row.status in counts) counts[row.status] = row.n;
  }
  return counts;
}

/* ---------------------------------------------------------- calibration */

/** Backfilled, still-current signals of one issuer from one run, with the actor role joined. */
export function calibrationSignalsForTicker(db, ticker, runId) {
  return db.prepare(`
    SELECT s.row_key, s.ticker, s.direction, s.informed_at, s.actor_id, s.actor_role,
           a.role AS actor_role_now
    FROM signals s LEFT JOIN actors a ON a.id = s.actor_id
    WHERE s.ticker = ? AND s.calibration = 1 AND s.calibration_run = ?
      AND ${CURRENT_SIGNAL}
    ORDER BY s.informed_at`).all(String(ticker).toUpperCase(), Number(runId));
}

/** All still-current calibration rows since a floor, with the actor role joined. */
export function calibrationSignals(db, { since } = {}) {
  const where = ["s.calibration = 1", CURRENT_SIGNAL];
  const params = [];
  if (since) { where.push("s.informed_at >= ?"); params.push(String(since).slice(0, 10)); }
  return db.prepare(`
    SELECT s.row_key, s.ticker, s.direction, s.informed_at, s.actor_id, s.actor_role,
           a.role AS actor_role_now
    FROM signals s LEFT JOIN actors a ON a.id = s.actor_id
    WHERE ${where.join(" AND ")}
    ORDER BY s.ticker, s.informed_at`).all(...params);
}

/** The close of the `days`-th stored bar strictly after `from`, or null when the horizon is open. */
export function closeAfterTradingDays(db, ticker, from, days) {
  const rows = db.prepare("SELECT d, close FROM price_bars WHERE ticker = ? AND d > ? ORDER BY d LIMIT ?")
    .all(String(ticker).toUpperCase(), from, Number(days));
  return rows.length >= days ? rows[days - 1] : null;
}

export function clearCalibrationEvidence(db) {
  db.prepare("DELETE FROM calibration_evidence").run();
}

export function upsertCalibrationEvidence(db, { role, horizonDays, n, hits, at, runId = null }) {
  db.prepare(`
    INSERT INTO calibration_evidence(role, horizon_days, n, hits, updated_at, run_id)
    VALUES(?,?,?,?,?,?)
    ON CONFLICT(role, horizon_days) DO UPDATE SET
      n = excluded.n, hits = excluded.hits, updated_at = excluded.updated_at, run_id = excluded.run_id`)
    .run(role, Number(horizonDays), Number(n), Number(hits), at, runId);
}

export function calibrationEvidence(db) {
  return db.prepare("SELECT * FROM calibration_evidence ORDER BY role").all();
}

/** Counts behind a calibration read: total calibration rows and how many are attributed to a run. */
export function calibrationCoverage(db) {
  const row = db.prepare(`
    SELECT COUNT(*) AS calibration, COALESCE(SUM(calibration_run IS NOT NULL), 0) AS attributed
    FROM signals WHERE calibration = 1`).get();
  return { calibration_signals: row.calibration, attributed_signals: row.attributed };
}
// --- Daily price cache. Raw bars only; adjusted and raw never share a figure. ---

export function upsertPriceBar(db, bar) {
  const events = typeof bar.events === "string" ? bar.events : JSON.stringify(bar.events ?? []);
  db.prepare(`
    INSERT INTO price_bars(ticker, d, open, high, low, close, adjclose, volume, events_json, source, retrieved_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(ticker, d) DO UPDATE SET
      open = excluded.open, high = excluded.high, low = excluded.low, close = excluded.close,
      adjclose = excluded.adjclose, volume = excluded.volume, events_json = excluded.events_json,
      source = excluded.source, retrieved_at = excluded.retrieved_at`)
    .run(
      String(bar.ticker).toUpperCase(), bar.d, bar.open ?? null, bar.high ?? null, bar.low ?? null,
      bar.close, bar.adjclose ?? null, bar.volume ?? null, events, bar.source ?? "yahoo",
      bar.retrieved_at
    );
}

export function getPriceBar(db, ticker, d) {
  return db.prepare("SELECT * FROM price_bars WHERE ticker = ? AND d = ?").get(String(ticker).toUpperCase(), d) ?? null;
}

/** Insert or replace one parsed OCC report. A rerun of the same symbol and day stays one row. */
export function upsertOccObservation(db, row) {
  const json = (value) => JSON.stringify(value ?? {});
  db.prepare(`
    INSERT INTO occ_observations(symbol, report_date, publication_date, fetched_at, call_volume,
      put_volume, call_volume_accounts_json, put_volume_accounts_json, series_count,
      call_open_interest, put_open_interest, series_json, spot, spot_source, raw_path, raw_sha256,
      source_id, ingest_run_id, calibration, created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(symbol, report_date) DO UPDATE SET
      publication_date = excluded.publication_date,
      fetched_at = excluded.fetched_at,
      call_volume = excluded.call_volume,
      put_volume = excluded.put_volume,
      call_volume_accounts_json = excluded.call_volume_accounts_json,
      put_volume_accounts_json = excluded.put_volume_accounts_json,
      series_count = excluded.series_count,
      call_open_interest = excluded.call_open_interest,
      put_open_interest = excluded.put_open_interest,
      series_json = excluded.series_json,
      spot = excluded.spot,
      spot_source = excluded.spot_source,
      raw_path = COALESCE(excluded.raw_path, occ_observations.raw_path),
      raw_sha256 = COALESCE(excluded.raw_sha256, occ_observations.raw_sha256),
      source_id = excluded.source_id,
      ingest_run_id = excluded.ingest_run_id,
      calibration = excluded.calibration`)
    .run(
      String(row.symbol).toUpperCase(), row.report_date, row.publication_date, row.fetched_at,
      row.call_volume ?? 0, row.put_volume ?? 0, json(row.call_volume_accounts),
      json(row.put_volume_accounts), row.series_count ?? 0, row.call_open_interest ?? 0,
      row.put_open_interest ?? 0, JSON.stringify(row.series ?? []), row.spot ?? null,
      row.spot_source ?? null, row.raw_path ?? null, row.raw_sha256 ?? null,
      row.source_id ?? "occ-options", row.ingest_run_id ?? null, row.calibration ?? 0,
      row.created_at
    );
}

export function getOccObservation(db, symbol, reportDate) {
  return db.prepare("SELECT * FROM occ_observations WHERE symbol = ? AND report_date = ?")
    .get(String(symbol).toUpperCase(), reportDate) ?? null;
}

export function occObservationsForDay(db, reportDate) {
  return db.prepare("SELECT * FROM occ_observations WHERE report_date = ? ORDER BY symbol")
    .all(reportDate);
}

/**
 * The newest prior sessions for one symbol, for the 20-session volume median and the prior open
 * interest. Strictly before the report day, so a rerun of the same day compares the same history.
 */
export function occPriorSessions(db, symbol, beforeDate, { limit = 20, sourceId = "occ-options" } = {}) {
  return db.prepare(`
    SELECT report_date, call_volume, put_volume, call_open_interest, put_open_interest
    FROM occ_observations
    WHERE symbol = ? AND report_date < ? AND source_id = ?
    ORDER BY report_date DESC LIMIT ?`)
    .all(String(symbol).toUpperCase(), beforeDate, String(sourceId), Number(limit));
}

/**
 * Settle every still-unpriced row on a ticker/day with a close the price hook just cached, the
 * calibration rows included; the clearing timestamp is the caller's.
 */
export function settleSignalClose(db, { ticker, d, close }) {
  return db.prepare(`UPDATE signals SET price_usd = ?, price_at_disclosure = ?, price_fallback = 1
    WHERE ticker = ? AND COALESCE(informed_at, substr(observed_at, 1, 10)) = ?
      AND (price_usd IS NULL OR price_usd <= 0)`)
    .run(close, close, String(ticker).toUpperCase(), d).changes;
}

/** The committee codes an official member currently carries, for the store's fit join. */
export function memberCommitteeCodes(db, bioguideId) {
  return db.prepare("SELECT comcode FROM member_committees WHERE bioguide_id = ?")
    .all(String(bioguideId)).map((entry) => entry.comcode);
}

/** The issuer's sector, or null before the stub has one, for the store's fit join. */
export function issuerSector(db, ticker) {
  return db.prepare("SELECT sector FROM issuers WHERE ticker = ?").get(String(ticker))?.sector ?? null;
}

export function rawClose(db, ticker, d) {
  return db.prepare("SELECT close FROM price_bars WHERE ticker = ? AND d = ?").get(String(ticker).toUpperCase(), d)?.close ?? null;
}

export function recordUnpricedDay(db, { ticker, d, reason, recorded_at }) {
  db.prepare(`
    INSERT INTO price_unpriced_days(ticker, d, reason, recorded_at) VALUES(?,?,?,?)
    ON CONFLICT(ticker, d) DO UPDATE SET reason = excluded.reason, recorded_at = excluded.recorded_at`)
    .run(String(ticker).toUpperCase(), d, reason, recorded_at);
}

export function getUnpricedDay(db, ticker, d) {
  return db.prepare("SELECT * FROM price_unpriced_days WHERE ticker = ? AND d = ?").get(String(ticker).toUpperCase(), d) ?? null;
}

export function clearUnpricedDay(db, ticker, d) {
  db.prepare("DELETE FROM price_unpriced_days WHERE ticker = ? AND d = ?").run(String(ticker).toUpperCase(), d);
}

/** A stored window that fully contains `from..to`; a backfill resume reuses it. */
export function priceRangeCovering(db, ticker, from, to) {
  return db.prepare(`
    SELECT * FROM price_history_ranges
    WHERE ticker = ? AND from_d <= ? AND to_d >= ? LIMIT 1`)
    .get(String(ticker).toUpperCase(), from, to) ?? null;
}

export function recordPriceRange(db, { ticker, from, to, retrieved_at }) {
  db.prepare(`
    INSERT INTO price_history_ranges(ticker, from_d, to_d, retrieved_at) VALUES(?,?,?,?)
    ON CONFLICT(ticker, from_d, to_d) DO UPDATE SET
      to_d = MAX(price_history_ranges.to_d, excluded.to_d),
      retrieved_at = excluded.retrieved_at`)
    .run(String(ticker).toUpperCase(), from, to, retrieved_at);
}

export function priceHistoryRangeCount(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM price_history_ranges").get().n;
}

export function priceHealth(db) {
  const bars = db.prepare("SELECT COUNT(*) AS n, MAX(retrieved_at) AS last, MAX(d) AS latest FROM price_bars").get();
  return {
    bars: bars.n,
    latest_bar_date: bars.latest ?? null,
    last_retrieved_at: bars.last ?? null,
    unpriced_days: db.prepare("SELECT COUNT(*) AS n FROM price_unpriced_days").get().n
  };
}

/** Split events strictly after `from` and up to and including `to`. */
export function splitEventsBetween(db, ticker, from, to) {
  if (!from || !to || to <= from) return [];
  const rows = db.prepare("SELECT d, events_json FROM price_bars WHERE ticker = ? AND d > ? AND d <= ? ORDER BY d")
    .all(String(ticker).toUpperCase(), from, to);
  const splits = [];
  for (const row of rows) {
    let events = [];
    try { events = JSON.parse(row.events_json || "[]"); } catch { events = []; }
    for (const event of events) {
      if (event?.type !== "split") continue;
      const numerator = Number(event.numerator);
      const denominator = Number(event.denominator);
      if (Number.isFinite(numerator) && Number.isFinite(denominator) && numerator > 0 && denominator > 0) {
        splits.push({ d: row.d, numerator, denominator });
      }
    }
  }
  return splits;
}

export function splitFactor(db, ticker, from, to) {
  return splitEventsBetween(db, ticker, from, to)
    .reduce((factor, event) => factor * (event.numerator / event.denominator), 1);
}

/* --------------------------------------------------------------- retention */

/** Raw paths older than `cutoff` that no open cohort or pick cites. */
export function retentionCandidates(db, cutoff) {
  return db.prepare(`
    SELECT s.raw_path AS path
    FROM signals s
    WHERE s.raw_path IS NOT NULL AND s.raw_pruned_at IS NULL
    GROUP BY s.raw_path
    HAVING MAX(s.observed_at) < ?
      AND SUM((SELECT COUNT(*) FROM cohorts c WHERE c.signal_id = s.id AND c.state = 'open')) = 0
      AND SUM((SELECT COUNT(*) FROM paper_positions p WHERE p.signal_id = s.id AND p.state = 'open')) = 0
    ORDER BY s.raw_path`).all(cutoff).map((row) => row.path);
}

/** Rejected or unparsed filings with no signal: they age out on fetch time only. */
export function inboxOnlyRawPaths(db, cutoff) {
  return db.prepare(`
    SELECT DISTINCT i.raw_path AS path FROM filings_inbox i
    WHERE i.raw_path IS NOT NULL AND i.raw_pruned_at IS NULL AND i.fetched_at < ?
      AND NOT EXISTS (SELECT 1 FROM signals s WHERE s.raw_path = i.raw_path)
    ORDER BY i.raw_path`).all(cutoff).map((row) => row.path);
}

export function markRawPrunedForSignals(db, path, at) {
  db.prepare("UPDATE signals SET raw_pruned_at = ? WHERE raw_path = ? AND raw_pruned_at IS NULL").run(at, path);
}

export function markRawPrunedForInbox(db, path, at) {
  db.prepare("UPDATE filings_inbox SET raw_pruned_at = ? WHERE raw_path = ? AND raw_pruned_at IS NULL").run(at, path);
}

export function unprunedRawPathCount(db) {
  return db.prepare(`
    SELECT COUNT(DISTINCT raw_path) AS n FROM signals
    WHERE raw_path IS NOT NULL AND raw_pruned_at IS NULL`).get().n;
}



/* ----------------------------------------------------------------- ledger */

/**
 * Current, non-superseded, non-withdrawn live signals. Calibration backfill rows stay out: they
 * inform priors and half-lives, but the forward ledger must start empty at go-live.
 */
export function currentLiveSignals(db, { direction = null, today = null } = {}) {
  const params = [];
  let where = `s.source = 'live' AND s.calibration = 0 AND ${CURRENT_SIGNAL}`;
  if (direction) { where += " AND s.direction = ?"; params.push(direction); }
  return db.prepare(`${SIGNAL_SELECT} WHERE ${where} ORDER BY s.observed_at, s.id`).all(...params)
    .map((row) => withAdjustedPrices(db, mapSignal(row), today));
}

/**
 * Current live signals that have never opened a cohort; the ledger opens both horizons. A
 * calibration backfill row is prior evidence and stays out of the forward ledger.
 */
export function signalsWithoutCohorts(db, { today = null } = {}) {
  return db.prepare(`${SIGNAL_SELECT} WHERE s.source = 'live' AND s.calibration = 0 AND ${CURRENT_SIGNAL}
    AND NOT EXISTS (SELECT 1 FROM cohorts c WHERE c.signal_id = s.id)
    ORDER BY s.observed_at, s.id`).all()
    .map((row) => withAdjustedPrices(db, mapSignal(row), today));
}

/** The day's stored AIX snapshot row for an issuer, if the day was materialised. */
export function dailyRank(db, d, ticker) {
  return db.prepare("SELECT * FROM daily_ranks WHERE d = ? AND ticker = ?").get(d, String(ticker).toUpperCase()) ?? null;
}

export function dailyRanks(db, d) {
  return db.prepare("SELECT * FROM daily_ranks WHERE d = ? ORDER BY rank").all(d);
}

export function latestDailyRank(db, ticker, onOrBefore = null) {
  const row = onOrBefore
    ? db.prepare("SELECT * FROM daily_ranks WHERE ticker = ? AND d <= ? ORDER BY d DESC LIMIT 1").get(String(ticker).toUpperCase(), onOrBefore)
    : db.prepare("SELECT * FROM daily_ranks WHERE ticker = ? ORDER BY d DESC LIMIT 1").get(String(ticker).toUpperCase());
  return row ?? null;
}

export function ledgerDay(db, d) {
  return db.prepare("SELECT * FROM ledger_days WHERE d = ?").get(d) ?? null;
}

export function recordLedgerDay(db, day) {
  db.prepare(`INSERT INTO ledger_days(d, created_at, rules_version, ranked_count, long_candidates,
    short_candidates, priced_count, unpriced_count, benchmark_priced, note)
    VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(d) DO NOTHING`)
    .run(day.d, day.created_at, day.rules_version, day.ranked_count, day.long_candidates,
      day.short_candidates, day.priced_count, day.unpriced_count, day.benchmark_priced, day.note ?? null);
}

export function insertDailyRank(db, rank) {
  db.prepare(`INSERT INTO daily_ranks(d, ticker, aix, tier, direction, components_json, rank,
    methodology_version, created_at) VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(d, ticker) DO NOTHING`)
    .run(rank.d, rank.ticker, rank.aix, rank.tier, rank.direction, rank.components_json,
      rank.rank, rank.methodology_version, rank.created_at);
}

export function ledgerDays(db, limit = 200) {
  return db.prepare("SELECT * FROM ledger_days ORDER BY d DESC LIMIT ?").all(clamp(limit, 1, 1000));
}

export function insertBook(db, { d, side, rules_version, notional, created_at }) {
  const info = db.prepare(`INSERT INTO paper_books(d, side, rules_version, notional, created_at)
    VALUES(?,?,?,?,?) ON CONFLICT(d, side) DO NOTHING`)
    .run(d, side, rules_version, notional, created_at);
  if (info.changes) return Number(info.lastInsertRowid);
  return db.prepare("SELECT id FROM paper_books WHERE d = ? AND side = ?").get(d, side)?.id ?? null;
}

export function insertPosition(db, position) {
  return Number(db.prepare(`
    INSERT INTO paper_positions(book_id, ticker, rank, aix, direction, signal_id, entry_date,
      entry_close, horizon_days, exit_date, state, created_at, accession, benchmark_symbol,
      sector_symbol, cost_rate, rules_version)
    VALUES(?,?,?,?,?,?,?,NULL,?,?,'open',?,?,?,?,?,?)`)
    .run(position.book_id, String(position.ticker).toUpperCase(), position.rank, position.aix,
      position.direction, position.signal_id ?? null, position.entry_date, position.horizon_days,
      position.exit_date, position.created_at, position.accession ?? null,
      position.benchmark_symbol ?? null, position.sector_symbol ?? null, position.cost_rate,
      position.rules_version).lastInsertRowid);
}

export function positionSignal(db, ticker, direction) {
  return db.prepare(`SELECT s.id, s.accession FROM signals s WHERE s.ticker = ? AND s.direction = ?
    AND s.source = 'live' AND ${CURRENT_SIGNAL} ORDER BY s.observed_at DESC, s.id DESC LIMIT 1`)
    .get(String(ticker).toUpperCase(), direction) ?? null;
}

/** Entry fills still waiting: the scheduled close is today or already past. */
export function pendingPositionEntries(db, day) {
  return db.prepare(`SELECT p.*, b.side, b.d AS book_d FROM paper_positions p JOIN paper_books b ON b.id = p.book_id
    WHERE p.state = 'open' AND p.entry_close IS NULL AND p.entry_date IS NOT NULL AND p.entry_date <= ?
    ORDER BY p.entry_date, p.id`).all(day);
}

export function fillPositionEntry(db, id, { entryClose, benchmarkEntry, sectorEntry }) {
  db.prepare(`UPDATE paper_positions SET entry_close = ?, benchmark_entry = ?, sector_entry_close = ?
    WHERE id = ? AND entry_close IS NULL`)
    .run(entryClose, benchmarkEntry ?? null, sectorEntry ?? null, id);
}

export function markPositionUnpriced(db, id, reason) {
  db.prepare("UPDATE paper_positions SET state = 'unpriced', unpriced_reason = ? WHERE id = ? AND state = 'open'")
    .run(reason, id);
}

/** Rows whose exact horizon close has arrived. */
export function positionsDueExit(db, day) {
  return db.prepare(`SELECT * FROM paper_positions WHERE state = 'open' AND entry_close IS NOT NULL
    AND exit_date IS NOT NULL AND exit_date <= ? ORDER BY exit_date, id`).all(day);
}

export function closePosition(db, id, { exitClose, benchmarkExit, sectorExit, issuerReturn, benchmarkReturn, excessReturn, sectorReturn, sectorExcessReturn }) {
  db.prepare(`UPDATE paper_positions SET state = 'closed', exit_close = ?, benchmark_exit = ?,
    sector_exit_close = ?, issuer_return = ?, benchmark_return = ?, excess_return = ?,
    sector_return = ?, sector_excess_return = ?
    WHERE id = ? AND state = 'open'`)
    .run(exitClose, benchmarkExit ?? null, sectorExit ?? null, issuerReturn, benchmarkReturn ?? null,
      excessReturn ?? null, sectorReturn ?? null, sectorExcessReturn ?? null, id);
}

export function pendingCohortEntries(db, day) {
  return db.prepare(`SELECT * FROM cohorts WHERE state = 'open' AND entry_close IS NULL
    AND entry_date IS NOT NULL AND entry_date <= ? ORDER BY entry_date, id`).all(day);
}

export function insertCohort(db, cohort) {
  return Number(db.prepare(`
    INSERT INTO cohorts(signal_id, row_key, ticker, direction, kind, observed_at, entry_date,
      entry_close, horizon_days, exit_date, state, created_at, accession, aix, cost_rate,
      rules_version, benchmark_symbol, sector_symbol)
    VALUES(?,?,?,?,?,?,?,NULL,?,?,'open',?,?,?,?,?,?,?)`)
    .run(cohort.signal_id, cohort.row_key, String(cohort.ticker).toUpperCase(), cohort.direction,
      cohort.kind, cohort.observed_at, cohort.entry_date, cohort.horizon_days, cohort.exit_date,
      cohort.created_at, cohort.accession ?? null, cohort.aix ?? null, cohort.cost_rate,
      cohort.rules_version, cohort.benchmark_symbol, cohort.sector_symbol ?? null).lastInsertRowid);
}

export function fillCohortEntry(db, id, { entryClose, benchmarkEntry, sectorEntry }) {
  db.prepare(`UPDATE cohorts SET entry_close = ?, benchmark_entry = ?, sector_entry_close = ?
    WHERE id = ? AND entry_close IS NULL`)
    .run(entryClose, benchmarkEntry ?? null, sectorEntry ?? null, id);
}

export function markCohortUnpriced(db, id, reason) {
  db.prepare("UPDATE cohorts SET state = 'unpriced', unpriced_reason = ? WHERE id = ? AND state = 'open'")
    .run(reason, id);
}

export function cohortsDueExit(db, day) {
  return db.prepare(`SELECT * FROM cohorts WHERE state = 'open' AND entry_close IS NOT NULL
    AND exit_date IS NOT NULL AND exit_date <= ? ORDER BY exit_date, id`).all(day);
}

export function closeCohort(db, id, { exitClose, benchmarkExit, sectorExit, issuerReturn, benchmarkReturn, excessReturn, sectorReturn, sectorExcessReturn }) {
  db.prepare(`UPDATE cohorts SET state = 'closed', exit_close = ?, benchmark_exit = ?,
    sector_exit_close = ?, issuer_return = ?, benchmark_return = ?, excess_return = ?,
    sector_return = ?, sector_excess_return = ?
    WHERE id = ? AND state = 'open'`)
    .run(exitClose, benchmarkExit ?? null, sectorExit ?? null, issuerReturn, benchmarkReturn ?? null,
      excessReturn ?? null, sectorReturn ?? null, sectorExcessReturn ?? null, id);
}

/** One outcome per cohort/position and horizon; a duplicate close is ignored. */
export function insertOutcome(db, outcome) {
  db.prepare(`
    INSERT INTO outcomes(cohort_id, position_id, horizon_days, measured_at, issuer_return,
      benchmark_return, excess_return, hit, benchmark_symbol, sector_symbol, sector_return,
      sector_excess_return, rules_version)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT DO NOTHING`)
    .run(outcome.cohort_id ?? null, outcome.position_id ?? null, outcome.horizon_days,
      outcome.measured_at, outcome.issuer_return ?? null, outcome.benchmark_return ?? null,
      outcome.excess_return ?? null, outcome.hit == null ? null : outcome.hit ? 1 : 0,
      outcome.benchmark_symbol ?? null, outcome.sector_symbol ?? null,
      outcome.sector_return ?? null, outcome.sector_excess_return ?? null, outcome.rules_version);
}

/**
 * Cohorts and picks whose source filing was superseded or withdrawn after they opened. The marked
 * columns stay null until the correction is appended, so a rerun never logs the same event twice.
 */
export function uncorrectedCohorts(db) {
  return db.prepare(`SELECT c.id, c.accession, c.row_key, s.superseded_by, s.withdrawn_at
    FROM cohorts c JOIN signals s ON s.id = c.signal_id
    WHERE c.superseded_at IS NULL AND (s.superseded_by IS NOT NULL OR s.withdrawn_at IS NOT NULL)
    ORDER BY c.id`).all();
}

export function uncorrectedPositions(db) {
  return db.prepare(`SELECT p.id, p.accession, s.superseded_by, s.withdrawn_at
    FROM paper_positions p JOIN signals s ON s.id = p.signal_id
    WHERE p.superseded_at IS NULL AND (s.superseded_by IS NOT NULL OR s.withdrawn_at IS NOT NULL)
    ORDER BY p.id`).all();
}

export function markCohortCorrected(db, id, { at, supersededBy }) {
  db.prepare("UPDATE cohorts SET superseded_at = COALESCE(superseded_at, ?), superseded_by = COALESCE(superseded_by, ?) WHERE id = ?")
    .run(at, supersededBy ?? null, id);
}

export function markPositionCorrected(db, id, { at, supersededBy }) {
  db.prepare("UPDATE paper_positions SET superseded_at = COALESCE(superseded_at, ?), superseded_by = COALESCE(superseded_by, ?) WHERE id = ?")
    .run(at, supersededBy ?? null, id);
}

export function appendLedgerEvent(db, event) {
  db.prepare(`INSERT INTO ledger_events(at, kind, cohort_id, position_id, accession, superseded_by, note)
    VALUES(?,?,?,?,?,?,?)`)
    .run(event.at, event.kind, event.cohort_id ?? null, event.position_id ?? null,
      event.accession ?? null, event.superseded_by ?? null, event.note ?? null);
}

export function ledgerEvents(db, limit = 200) {
  return db.prepare("SELECT * FROM ledger_events ORDER BY at DESC, id DESC LIMIT ?").all(clamp(limit, 1, 1000));
}

/* ---------------------------------------------------------- ledger reads */

/** Materialised ledger days; the clock the 60-day read and 120-day kill run on. */
export function ledgerDayCount(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM ledger_days").get().n;
}

/** Cohorts paged for an agent read, newest observation first, with any outcome attached. */
export function listCohorts(db, { state = null, horizon = null, limit = 50, offset = 0 } = {}) {
  const where = [];
  const params = [];
  if (state) { where.push("c.state = ?"); params.push(state); }
  if (horizon) { where.push("c.horizon_days = ?"); params.push(Number(horizon)); }
  return db.prepare(`
    SELECT c.*, o.hit AS outcome_hit, o.excess_return AS outcome_excess
    FROM cohorts c LEFT JOIN outcomes o ON o.cohort_id = c.id AND o.horizon_days = c.horizon_days
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY c.observed_at DESC, c.id DESC LIMIT ? OFFSET ?`)
    .all(...params, clamp(limit, 1, 200), offset);
}

export function closedCohorts(db, { horizon = 5, rulesVersion = null } = {}) {
  const params = [horizon];
  let sql = `SELECT c.id, c.ticker, c.direction, c.aix, c.issuer_return, c.benchmark_return,
    c.excess_return, c.sector_return, c.sector_excess_return, c.unpriced_reason, c.rules_version
    FROM cohorts c WHERE c.state = 'closed' AND c.horizon_days = ?`;
  if (rulesVersion) { sql += " AND c.rules_version = ?"; params.push(rulesVersion); }
  return db.prepare(sql).all(...params);
}

export function cohortCounts(db, rulesVersion = null) {
  const params = [];
  let where = "";
  if (rulesVersion) { where = " WHERE rules_version = ?"; params.push(rulesVersion); }
  const counts = { open: 0, closed: 0, unpriced: 0 };
  for (const row of db.prepare(`SELECT state, COUNT(*) AS n FROM cohorts${where} GROUP BY state`).all(...params)) {
    if (row.state in counts) counts[row.state] = row.n;
  }
  counts.superseded = db.prepare(`SELECT COUNT(*) AS n FROM cohorts WHERE superseded_at IS NOT NULL${rulesVersion ? " AND rules_version = ?" : ""}`).get(...params).n;
  return counts;
}

export function books(db, { side = null } = {}) {
  const where = side ? "WHERE side = ?" : "";
  return db.prepare(`SELECT * FROM paper_books ${where} ORDER BY d DESC, side`).all(...(side ? [side] : []));
}

export function positionsForBook(db, bookId) {
  return db.prepare("SELECT * FROM paper_positions WHERE book_id = ? ORDER BY horizon_days, rank").all(bookId);
}

export function pricedPositionsForSide(db, side) {
  return db.prepare(`SELECT p.*, b.d AS book_d FROM paper_positions p JOIN paper_books b ON b.id = p.book_id
    WHERE b.side = ? AND p.state <> 'unpriced' AND p.entry_close IS NOT NULL
    ORDER BY b.d, p.rank`).all(side);
}

export function positionCounts(db, rulesVersion = null) {
  const params = [];
  let where = "";
  if (rulesVersion) { where = " WHERE rules_version = ?"; params.push(rulesVersion); }
  const counts = { open: 0, closed: 0, unpriced: 0 };
  for (const row of db.prepare(`SELECT state, COUNT(*) AS n FROM paper_positions${where} GROUP BY state`).all(...params)) {
    if (row.state in counts) counts[row.state] = row.n;
  }
  counts.superseded = db.prepare(`SELECT COUNT(*) AS n FROM paper_positions WHERE superseded_at IS NOT NULL${rulesVersion ? " AND rules_version = ?" : ""}`).get(...params).n;
  return counts;
}

/** Positions whose scheduled entry or exit date has arrived but whose price is absent. */
export function pendingEntriesDue(db, day) {
  const counts = db.prepare(`SELECT
    (SELECT COUNT(*) FROM cohorts WHERE state = 'open' AND entry_close IS NULL AND entry_date <= ?) AS cohorts,
    (SELECT COUNT(*) FROM paper_positions WHERE state = 'open' AND entry_close IS NULL AND entry_date <= ?) AS positions`).get(day, day);
  return counts;
}

/**
 * Every actor with its cohort evidence and live committee assignments, unpaged, for one
 * snapshot's shrinkage. Scoring needs the whole roster: a member outside the first hundred by
 * alpha must still be found when their filing is scored.
 */
export function allActorsWithEvidence(db) {
  const evidence = actorEvidence(db);
  return db.prepare(`
    SELECT a.*, (SELECT group_concat(mc.comcode) FROM member_committees mc
      WHERE mc.bioguide_id = a.bioguide_id) AS committees
    FROM actors a`).all().map((row) => {
    const entry = evidence.get(row.id);
    return { ...mapActor(row), cohort_n: entry?.n ?? 0, cohort_hits: entry?.hits ?? 0 };
  });
}

/** Tickers the ledger must price on top of the universe: open rows and both benchmark legs. */
export function ledgerOpenSymbols(db) {
  const rows = db.prepare(`
    SELECT ticker AS symbol FROM cohorts WHERE state = 'open'
    UNION SELECT ticker FROM paper_positions WHERE state = 'open'
    UNION SELECT benchmark_symbol FROM cohorts WHERE benchmark_symbol IS NOT NULL
    UNION SELECT sector_symbol FROM cohorts WHERE sector_symbol IS NOT NULL
    UNION SELECT benchmark_symbol FROM paper_positions WHERE benchmark_symbol IS NOT NULL
    UNION SELECT sector_symbol FROM paper_positions WHERE sector_symbol IS NOT NULL`).all();
  return rows.map((row) => row.symbol).filter(Boolean);
}

export function bookHasPositions(db, bookId) {
  return Boolean(db.prepare("SELECT 1 FROM paper_positions WHERE book_id = ? LIMIT 1").get(bookId));
}

/** Recent closes for one ticker, for marking a paper book's equity curve. */
export function closeSeries(db, ticker, from, to) {
  return db.prepare("SELECT d, close FROM price_bars WHERE ticker = ? AND d >= ? AND d <= ? ORDER BY d")
    .all(String(ticker).toUpperCase(), from, to);
}

export function ledgerDayAxis(db) {
  return db.prepare("SELECT d FROM ledger_days ORDER BY d").all().map((row) => row.d);
}

/** Closed cohorts of one horizon under the current rules version, with the AIX they opened at. */
export function closedCohortRows(db, { horizon, rulesVersion }) {
  return db.prepare(`SELECT aix, issuer_return, benchmark_return, excess_return, sector_return,
    sector_excess_return FROM cohorts
    WHERE state = 'closed' AND horizon_days = ? AND rules_version = ?
    ORDER BY observed_at`).all(horizon, rulesVersion);
}

/** Closed book positions of one side and horizon under the current rules version. */
export function closedPositionRows(db, { side, horizon, rulesVersion }) {
  return db.prepare(`SELECT p.excess_return, p.issuer_return FROM paper_positions p
    JOIN paper_books b ON b.id = p.book_id
    WHERE b.side = ? AND p.state = 'closed' AND p.horizon_days = ? AND p.rules_version = ?`)
    .all(side, horizon, rulesVersion);
}

export function ledgerEventCount(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM ledger_events").get().n;
}

export function ledgerStartedOn(db) {
  return db.prepare("SELECT MIN(d) AS d FROM ledger_days").get()?.d ?? null;
}

/**
 * Unpriced rows grouped by the reason the engine recorded. A reason is evidence, never a guess at
 * a fill, so both cohorts and picks are counted and then merged by reason.
 */
export function unpricedReasons(db, rulesVersion = null) {
  const where = rulesVersion ? " AND rules_version = ?" : "";
  const params = rulesVersion ? [rulesVersion] : [];
  const merged = new Map();
  const add = (row) => {
    const entry = merged.get(row.reason) ?? { reason: row.reason, cohorts: 0, positions: 0 };
    entry[row.table] = row.n;
    merged.set(row.reason, entry);
  };
  for (const row of db.prepare(`SELECT unpriced_reason AS reason, COUNT(*) AS n FROM cohorts
    WHERE unpriced_reason IS NOT NULL${where} GROUP BY unpriced_reason`).all(...params)) {
    add({ ...row, table: "cohorts" });
  }
  for (const row of db.prepare(`SELECT unpriced_reason AS reason, COUNT(*) AS n FROM paper_positions
    WHERE unpriced_reason IS NOT NULL${where} GROUP BY unpriced_reason`).all(...params)) {
    add({ ...row, table: "positions" });
  }
  return [...merged.values()].sort((a, b) => a.reason.localeCompare(b.reason));
}

/** State clause shared by the ledger list reads; `superseded` is a flag, not an engine state. */
function ledgerStateClause(alias, state) {
  if (state === "superseded") return `${alias}.superseded_at IS NOT NULL`;
  if (state && state !== "all") return `${alias}.state = '${state}'`;
  return null;
}

/**
 * Book rows with their positions, newest book first. Open and closed rows both return; the caller
 * labels what it gets. `state` may be `all`, `open`, `closed`, `unpriced` or `superseded`.
 */
export function ledgerBookRows(db, { side = null, state = "all", limit = 100 } = {}) {
  const filters = [];
  const params = [];
  if (side) { filters.push("b.side = ?"); params.push(side); }
  const stateClause = ledgerStateClause("p", state);
  if (stateClause) filters.push(stateClause);
  const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
  return db.prepare(`SELECT p.*, b.d AS book_d, b.side, b.rules_version AS book_rules_version,
    b.notional
    FROM paper_positions p JOIN paper_books b ON b.id = p.book_id
    ${where} ORDER BY b.d DESC, b.side, p.horizon_days, p.rank LIMIT ?`).all(...params, clamp(limit, 1, 200));
}

/** Cohort rows across open, closed and unpriced states, newest observation first. */
export function ledgerCohortRows(db, { state = "all", horizon = null, limit = 100 } = {}) {
  const filters = [];
  const params = [];
  if (horizon) { filters.push("c.horizon_days = ?"); params.push(horizon); }
  const stateClause = ledgerStateClause("c", state);
  if (stateClause) filters.push(stateClause);
  const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
  return db.prepare(`SELECT c.* FROM cohorts c
    ${where} ORDER BY c.observed_at DESC, c.horizon_days, c.id LIMIT ?`).all(...params, clamp(limit, 1, 200));
}




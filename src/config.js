// Every tunable in one place. Bump METHODOLOGY_VERSION when a weight changes.
import { fileURLToPath } from "node:url";

// Demo desks keep the aix-1 fixture methodology. The live desk selects aix-4 at the DB.
export const METHODOLOGY_VERSION = "aix-1";
export const LIVE_METHODOLOGY_VERSION = "aix-4";

/** The version a database of `mode` scores under. Never compare scores across versions. */
export function methodologyFor(mode) {
  return mode === "live" ? LIVE_METHODOLOGY_VERSION : METHODOLOGY_VERSION;
}
export const APP_NAME = "FarOut";
export const APP_TAGLINE = "Who knew before the market did.";

/** `FAROUT_MODE` is `live` by default after setup; `demo` selects the fixture desk explicitly. */
export function modeFromEnv(raw = process.env.FAROUT_MODE) {
  const value = String(raw ?? "").trim().toLowerCase();
  if (!value) return "live";
  if (value !== "demo" && value !== "live") {
    throw new Error(`FAROUT_MODE must be "live" or "demo", got "${raw}".`);
  }
  return value;
}

export function dbPathFor(mode, override = process.env.FAROUT_DB) {
  if (override) return override;
  return fileURLToPath(new URL(mode === "live" ? "../data/live.db" : "../data/farout.db", import.meta.url));
}

export const MODE = modeFromEnv();
export const DEMO_DB_PATH = dbPathFor("demo", "");
export const LIVE_DB_PATH = dbPathFor("live", "");
export const DB_PATH = dbPathFor(MODE);

// SEC fair-access identity. The declared contact is one local file; ingest refuses while unset.
export const CONTACT_FILE_PATH = process.env.FAROUT_CONTACT_FILE
  || fileURLToPath(new URL("../data/contact.txt", import.meta.url));
export const SEC_TICKER_FILE_URL = "https://www.sec.gov/files/company_tickers_exchange.json";
export const SEC_SUBMISSIONS_URL = "https://data.sec.gov/submissions/";
// The XBRL company-concept API: one JSON document per CIK, taxonomy and tag.
export const SEC_COMPANYCONCEPT_URL = "https://data.sec.gov/api/xbrl/companyconcept/";
export const SEC_ARCHIVE_URL = "https://www.sec.gov/Archives/edgar/data/";
// Daily indexes are dated and quarter-foldered; the text index is primary, the JSON one fallback.
export const SEC_DAILY_INDEX_URL = "https://www.sec.gov/Archives/edgar/daily-index/";

// House Clerk financial disclosure. The annual index is one ZIP with an XML and a TXT copy of the
// same rows; no rate limit is published, so it takes the same one-request-per-second politeness as
// EDGAR (a personal, non-commercial tool polling a few times a day is well inside observed use).
export const HOUSE_DISCLOSURE_URL = "https://disclosures-clerk.house.gov/public_disc/";
export const HOUSE_MEMBER_DATA_URL = "https://clerk.house.gov/xml/lists/MemberData.xml";
export const HOUSE_MIN_REQUEST_INTERVAL_MS = 1000;
export const HOUSE_MAX_ATTEMPTS = 3;
export const HOUSE_BACKOFF_MS = 1000;
// A resumed House backfill advances one page at a time; the page is a DocID-class slice of one year
// so an interruption loses at most one page's work.
export const HOUSE_BACKFILL_PAGE_SIZE = 30;
// The official member list is a daily snapshot; a stored list younger than this is reused.
export const MEMBERS_STALE_HOURS = 24;

// FINRA equity short interest. One async bulk pull per official publication cycle, settled on the
// 15th and last business day and published on the seventh business day after settlement. The API is
// keyless and undocumented as to a numeric rate limit; it gets the same one-request-per-second
// politeness as EDGAR, one cycle per run. Attribution lives in docs/SOURCES.md.
export const FINRA_API_URL = "https://api.finra.org/data/group/otcMarket/name/consolidatedShortInterest";
// The host sits behind Cloudflare; a browser-shaped, still-identifying UA is the safe client shape.
export const FINRA_USER_AGENT = "Mozilla/5.0 (compatible; FarOut/0.2; personal non-commercial desk)";
export const FINRA_MIN_REQUEST_INTERVAL_MS = 1000;
export const FINRA_MAX_ATTEMPTS = 3;
export const FINRA_BACKOFF_MS = 1000;
export const FINRA_RESULT_LIMIT = 100_000;
// An async job is polled about once a second; a full cycle completes in seconds, so a minute is a
// generous ceiling before the cycle is left for the next run.
export const FINRA_POLL_ATTEMPTS = 60;
export const FINRA_POLL_INTERVAL_MS = 1000;
// Threshold-multiple edges for the ratio strength model. One unit is the 20% change threshold, so a
// 30% move is 1.5, 40% is 2, and an 80% move reaches the top tier. Deliberately steeper than the
// generic fallback: a half-cycle print needs a large move to carry full strength.
export const FINRA_RATIO_TIERS = Object.freeze([1.5, 2, 3, 4]);

// OCC options positioning. Two volume sides plus the per-symbol series list are three keyless
// requests; the source keeps them at one per second and caches the raw JSON by symbol and report
// day, so a rerun spends no request. The report day is the prior session, because OCC publishes
// after the close and serves a completed session's file the next business day.
export const OCC_BASE_URL = "https://marketdata.theocc.com";
export const OCC_BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 FarOut/0.2";
export const OCC_PACE_MS = 1000;
export const OCC_RETRIES = 3;
export const OCC_TIMEOUT_MS = 30_000;
export const OCC_CACHE_DIR = fileURLToPath(new URL("../data/occ-cache", import.meta.url));

// Politeness: one request per second (a 10x margin under the 10/s fair-access limit),
// with bounded exponential backoff on 403/429 and 5xx.
export const SEC_MIN_REQUEST_INTERVAL_MS = 1000;
export const SEC_MAX_ATTEMPTS = 3;
export const SEC_BACKOFF_MS = 1000;

// After a persistent 403/429 no scheduled run starts work again until this cooldown passes.
// The SEC says access resumes after ten minutes under the limit, so fifteen is a safe floor.
export const SEC_THROTTLE_COOLDOWN_MINUTES = 15;
// The manual escape hatch the runbook names: it clears the cooldown and resumes the cursors.
export const INGEST_RESUME_COMMAND = "pnpm ingest:resume";

// Seven days of downtime are healed by the cursor floor; older gaps need the backfill.
export const INGEST_CATCHUP_DAYS = 7;

// Calibration backfill: twelve months, a manual job that walks submissions history pages. It keeps
// its own progress (the nightly cursor is untouched) and prices history in chunks under Yahoo's
// one-year chart range. Backfilled rows are marked `calibration` and never open ledger picks.
export const BACKFILL_MONTHS = 12;
export const BACKFILL_STALE_RUN_MINUTES = 180;
export const BACKFILL_PRICE_CHUNK_DAYS = 90;
export const YAHOO_MAX_RANGE_DAYS = 365;
export const CALIBRATION_HORIZON_TRADING_DAYS = 20;
export const BACKFILL_NOTES_PATH = fileURLToPath(new URL("../data/backfill/notes.md", import.meta.url));
// A run that has been "running" longer than this is stale and no longer blocks a new one.
export const INGEST_STALE_RUN_MINUTES = 60;
export const RAW_DIR = fileURLToPath(new URL("../data/raw", import.meta.url));
// Raw XML is kept 90 days; signals, bars and the ledger stay forever and keep their SEC URL.
export const RAW_RETENTION_DAYS = 90;

// The nightly task's rotating log. Five files of 5 MB are five bad weeks, not a disk-filler.
export const INGEST_LOG_PATH = fileURLToPath(new URL("../data/logs/ingest.log", import.meta.url));
export const INGEST_LOG_MAX_BYTES = 5_000_000;
export const INGEST_LOG_KEEP = 5;

// The committed ingest universe and the exchanges its tickers must resolve on.
export const UNIVERSE_FILE_PATH = fileURLToPath(new URL("../data/universe.txt", import.meta.url));
export const UNIVERSE_MIN_NAMES = 400;
export const UNIVERSE_EXCHANGES = ["NYSE", "Nasdaq", "NYSE American", "NYSE Arca", "Cboe US", "CBOE", "TXSE", "BATS"];

export const PORT = Number(process.env.FAROUT_PORT || 8787);
export const HOST = process.env.FAROUT_HOST || "127.0.0.1";
export const KEY_PATH = process.env.FAROUT_KEY || fileURLToPath(new URL("../data/api-key.txt", import.meta.url));

export const LENSES = {
  insiders: { label: "Informed holders", blurb: "Insider open-market activity, 13F conviction changes, committee-relevant congressional trades." },
  disclosures: { label: "Disclosure texture", blurb: "What changed between filings: risk factors, guidance language, concentration, segment reporting." },
  positioning: { label: "Positioning", blurb: "Short-interest surges, options skew flips, unusual directional volume." },
  futures: { label: "Physical supply", blurb: "Registered COMEX metal behind open interest, and the delivery notices filed against it." }
};

// half_life: days until a signal keeps half its weight. expected: nominal move still available.
export const KINDS = {
  open_market_buy:      { lens: "insiders",    halfLife: 21, expected: 0.06, label: "Open-market purchase" },
  open_market_sell:     { lens: "insiders",    halfLife: 21, expected: 0.06, label: "Open-market sale" },
  cluster_buy:          { lens: "insiders",    halfLife: 18, expected: 0.08, label: "Cluster insider buy" },
  cluster_sell:         { lens: "insiders",    halfLife: 18, expected: 0.04, label: "Cluster insider sale" },
  plan_exit:            { lens: "insiders",    halfLife: 24, expected: 0.05, label: "10b5-1 plan exit" },
  option_exercise_hold: { lens: "insiders",    halfLife: 26, expected: 0.04, label: "Exercise and hold" },

  new_position:        { lens: "insiders",    halfLife: 30, expected: 0.05, label: "New 13F position" },
  position_increase:   { lens: "insiders",    halfLife: 30, expected: 0.05, label: "13F position increase" },
  position_exit:       { lens: "insiders",    halfLife: 30, expected: 0.05, label: "13F position exit" },

  committee_adjacent_buy:  { lens: "insiders", halfLife: 14, expected: 0.04, label: "Committee-adjacent buy" },
  committee_adjacent_sell: { lens: "insiders", halfLife: 14, expected: 0.04, label: "Committee-adjacent sale" },
  late_disclosure:         { lens: "insiders", halfLife: 14, expected: 0.03, label: "Late STOCK Act disclosure" },

  risk_factor_added:     { lens: "disclosures", halfLife: 45, expected: 0.05, label: "Risk factor added" },
  risk_factor_removed:   { lens: "disclosures", halfLife: 45, expected: 0.05, label: "Risk factor removed" },
  guidance_tone_shift:   { lens: "disclosures", halfLife: 35, expected: 0.06, label: "Guidance language shift" },
  customer_concentration:{ lens: "disclosures", halfLife: 50, expected: 0.04, label: "Customer concentration" },
  segment_disclosure_shift:{ lens: "disclosures", halfLife: 50, expected: 0.04, label: "Segment disclosure shift" },
  mdna_hedge_added:      { lens: "disclosures", halfLife: 40, expected: 0.05, label: "MD&A hedge added" },

  short_interest_surge:  { lens: "positioning", halfLife: 10, expected: 0.07, label: "Short-interest surge" },
  short_interest_drop:   { lens: "positioning", halfLife: 10, expected: 0.07, label: "Short covering" },
  options_skew_bearish:  { lens: "positioning", halfLife: 8,  expected: 0.07, label: "Bearish skew flip" },
  options_skew_bullish:  { lens: "positioning", halfLife: 8,  expected: 0.07, label: "Bullish skew flip" },
  unusual_call_volume:   { lens: "positioning", halfLife: 8,  expected: 0.07, label: "Unusual call volume" },
  unusual_put_volume:    { lens: "positioning", halfLife: 8,  expected: 0.07, label: "Unusual put volume" },
  // The futures lens says one thing four ways: paper outruns metal. Every kind is bullish.
  registered_cover_low:  { lens: "futures",     halfLife: 10, expected: 0.08, label: "Registered cover low" },
  registered_withdrawal_surge:  { lens: "futures",     halfLife: 12, expected: 0.06, label: "Registered withdrawal surge" },
  notice_unstopped:      { lens: "futures",     halfLife: 6,  expected: 0.09, label: "Unowned delivery notices" },
  notice_queue_build:    { lens: "futures",     halfLife: 6,  expected: 0.09, label: "Delivery queue building" },
  dealer_net_short_extreme:        { lens: "futures", halfLife: 14, expected: 0.07, label: "Swap dealer net short extreme" },
  managed_money_net_long_extreme:  { lens: "futures", halfLife: 14, expected: 0.06, label: "Managed money net long extreme" },
  open_interest_surge:             { lens: "futures", halfLife: 10, expected: 0.06, label: "Open interest surge" }
};

export const DIRECTIONS = ["bullish", "bearish", "neutral"];

export const TIERS = [
  { id: "critical", min: 72 },
  { id: "high", min: 58 },
  { id: "watch", min: 42 },
  { id: "ambient", min: 0 }
];

export const WEIGHTS = {
  reliabilityFloor: 0.35,
  reliabilitySpan: 0.65,
  structuralReliability: 0.55,
  lagFloor: 0.8,
  lagSpan: 0.2,
  lagSaturationDays: 60,
  corroborationStep: 0.12,
  corroborationCap: 3,
  freshnessHalfLife: 14,
  crowdingFloor: 0.4,
  crowdingSpan: 0.6,
  edgeFloor: 0.45,
  edgeSpan: 0.55,
  freshnessFloor: 0.75,
  freshnessSpan: 0.25,
  scaleDivisor: 2.2,
  tanhDivisor: 2.4
};

/**
 * AIX-2 live constants, exactly ADR-0007, still the insider half of AIX-3. The aix-1 constants
 * above stay untouched so the demo desk keeps scoring its authored rows the same way forever.
 *
 * Value tiers are upper-exclusive edges: `< $50k` 1, `$50k–$150k` 2, `$150k–$500k` 3,
 * `$500k–$2M` 4, `> $2M` 5. An unknown value holds `unknownValueBase` (the 1–5 midpoint) rather
 * than the bottom tier, because unknown is not zero.
 */
export const AIX2 = {
  valueTiers: [50_000, 150_000, 500_000, 2_000_000],
  unknownValueBase: 3,
  roleBonusRoles: ["ceo", "cfo", "ten_percent_owner"],
  clusterFilings: 3,
  clusterWindowTradingDays: 5,
  clusterStrengthFloor: 4,
  repeatWindowDays: 30,
  crowdingBase: 0.1,
  crowdingDrift: 0.45,
  crowdingRepeat: 0.1,
  crowdingMin: 0.05,
  crowdingMax: 0.95,
  alphaShrinkage: 20,
  alphaMin: 0.15,
  alphaMax: 0.9,
  alphaUsableCohorts: 5,
  rolePriorDefault: 0.5,
  rolePriors: { ceo: 0.65, cfo: 0.55, director: 0.5, ten_percent_owner: 0.6 }
};

/**
 * AIX-2 decay and expected moves. Purchases 21d/5%, sales 24d/4%, derived clusters 18d — 5% for a
 * buy cluster, 4% for a sale cluster. Kinds outside this table take the live descriptor's values,
 * so a congressional source's half-life is data; demo-only lenses fall back to their `KINDS` entry.
 */
export const AIX2_KINDS = {
  open_market_buy: { halfLife: 21, expected: 0.05 },
  open_market_sell: { halfLife: 24, expected: 0.04 },
  cluster_buy: { halfLife: 18, expected: 0.05 },
  cluster_sell: { halfLife: 18, expected: 0.04 },
  plan_exit: { halfLife: 24, expected: 0.04 }
};

/**
 * AIX-1 and AIX-2 are untouched. AIX-3 adds the late STOCK Act disclosure. AIX-4 adds the
 * positioning lens, whose kinds are deliberately absent from every table: both positioning
 * descriptors supply their own half-life, expected move and threshold edges, so a structural print
 * can be retuned without a scorer or table edit.
 */
export const AIX3_KINDS = {
  ...AIX2_KINDS,
  late_disclosure: { halfLife: 14, expected: 0.03 }
};

/** AIX-4 inherits AIX-3; the positioning kinds come entirely from their descriptors. */
export const AIX4_KINDS = {
  ...AIX3_KINDS
};

/**
 * The House band edges the congressional strength model reads, upper-exclusive. A reported band's
 * midpoint is run through these; the source's descriptor sets the cap and the unknown midpoint.
 */
export const HOUSE_BAND_TIERS = Object.freeze([50_000, 150_000, 500_000, 2_000_000]);

/**
 * Committee jurisdictions by sector, House codes. Only the committees with a sector jurisdiction
 * count: Energy & Commerce, Financial Services, Armed Services, Agriculture, Ways & Means and the
 * commerce/infrastructure committee. A sector with no mapping can never be a committee fit.
 */
export const SECTOR_COMMITTEES = Object.freeze({
  "information technology": Object.freeze(["EC00"]),
  "health care": Object.freeze(["EC00", "WM00"]),
  financials: Object.freeze(["FS00"]),
  "consumer discretionary": Object.freeze(["EC00", "WM00"]),
  "consumer staples": Object.freeze(["AG00", "WM00"]),
  energy: Object.freeze(["EC00"]),
  utilities: Object.freeze(["EC00"]),
  industrials: Object.freeze(["AS00", "PW00"]),
  "communication services": Object.freeze(["EC00"]),
  "real estate": Object.freeze(["FS00"]),
  materials: Object.freeze(["AG00", "PW00"]),
  // Sub-industry keys the demo fixtures and the committed universe use.
  semiconductors: Object.freeze(["EC00"]),
  solar: Object.freeze(["EC00"]),
  biotechnology: Object.freeze(["EC00", "WM00"]),
  "electrical equipment": Object.freeze(["EC00", "AS00"]),
  "engineering & construction": Object.freeze(["AS00", "PW00"]),
  machinery: Object.freeze(["AS00"]),
  apparel: Object.freeze(["WM00"]),
  beverages: Object.freeze(["AG00"]),
  restaurants: Object.freeze(["WM00"]),
  fintech: Object.freeze(["FS00"]),
  banks: Object.freeze(["FS00"]),
  "interactive media": Object.freeze(["EC00"]),
  software: Object.freeze(["EC00"]),
  "oil & gas": Object.freeze(["EC00"])
});

/** The committee codes with jurisdiction over `sector`, or an empty list when unmapped. */
export function committeesForSector(sector) {
  return SECTOR_COMMITTEES[String(sector ?? "").trim().toLowerCase()] ?? [];
}

/** A structural positioning print needs a same-direction second lens or this AIX to reach a book. */
export const POSITIONING_BOOK_AIX = 72;

// COMEX physicals. The lens carries no book slot: a contract is research, and the evidence that
// would earn one is written up in ADR-0012. One unit of a ratio is the threshold named beside it, so
// the tier edges below are multiples of that threshold and not of a contract count.
/** Registered stock under this many days of paper interest is scarce. */
export const FUTURES_COVER_LOW_DAYS = 3;
/** Registrations falling by this share over the drain window is a drain; a drain leg needs both. */
export const FUTURES_REGISTERED_DRAIN_RATIO = 0.3;
export const FUTURES_REGISTERED_DRAIN_SESSIONS = 10;
/** Cancelled tonnage above this share of registered stock is metal already spoken for. */
export const FUTURES_CANCEL_SHARE = 0.2;
/** Notices without a stop above this share are shorts still hunting metal. */
export const FUTURES_UNSTOPPED_SHARE = 0.5;
/** Day-one notices above this share of paper interest is a queue being built. Two percent is large:
 * day-one notices typically run one to three percent of open interest. */
export const FUTURES_QUEUE_BUILD_SHARE = 0.02;
/** Notice kinds fire only this many days before the contract's first notice day. */
export const FUTURES_DELIVERY_WINDOW_DAYS = 30;
export const FUTURES_RATIO_TIERS = Object.freeze([1, 1.5, 2, 3, 4]);

// The cohort report. A threshold typed by hand guesses at a market's own distribution; a percentile of
// its last three years measures that distribution instead. The floor stops a kind firing off a short,
// unrepresentative sample.
export const COT_PERCENTILE = 0.9;
export const COT_MIN_OBSERVATIONS = 100;
export const COT_BASELINE_YEARS = 3;
export const COT_RATIO_TIERS = Object.freeze([1, 1.25, 1.5, 2, 3]);
export const COT_API_URL = "https://www.cftc.gov/files/dea/history";
export const COT_USER_AGENT = "FarOut/0.2 (personal non-commercial desk)";
export const COT_PACE_MS = 1000;
/**
 * How far open interest must rise over four weeks, on a base this thick, to count as a surge. Measured
 * over 45 four-week changes per market in the 2026 archive: p90 runs 7.1–11.9%, p95 8.6–14.3%, the
 * maximum 13–19%. Twelve percent sits near p95 and fires a handful of times a year per market; a typed
 * 25% would almost never fire.
 */
export const COI_SURGE_RATIO = 0.12;
export const COI_SURGE_WEEKS = 4;
export const COI_MIN_BASE = 20_000;
/** The three markets, exactly as the report names them. */
export const COT_MARKETS = Object.freeze({
  GC: "GOLD - COMMODITY EXCHANGE INC.",
  SI: "SILVER - COMMODITY EXCHANGE INC.",
  HG: "COPPER- #1 - COMMODITY EXCHANGE INC."
});
// A scan gets two OCR attempts; a third try is a human decision (`--force`).
export const OCR_MAX_ATTEMPTS = 2;

// COMEX publishes the physical reports the lens reads. The host 403s this machine by egress IP, so
// the archive is a first-class route, not an emergency one — but a snapshot older than the bound is
// refused rather than stored as if it were today's.
export const COMEX_BASE = "https://www.cmegroup.com";
export const COMEX_DELIVERY_PATH = "/delivery_reports";
export const COMEX_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 FarOut/0.2";
export const COMEX_PACE_MS = 1000;
export const COMEX_TIMEOUT_MS = 30_000;
export const COMEX_SNAPSHOT_MAX_AGE_DAYS = 4;
/** The archive rate-limits by burst far harder than CME does; its own pace is one request per two seconds. */
export const COMEX_ARCHIVE_PACE_MS = 2000;
export const COMEX_ARCHIVE_ATTEMPTS = 2;
export const COMEX_AVAILABILITY_URL = "https://archive.org/wayback/available";
/** Per-metal stock workbooks, in root order. The filename is the exchange's, never ours. */
export const COMEX_STOCK_FILES = Object.freeze({ GC: "Gold_Stocks.xls", SI: "Silver_stocks.xls", HG: "Copper_Stocks.xls" });
export const COMEX_NOTICE_FILE = "MetalsIssuesAndStopsReport.pdf";
/** FND calendars, one page per metal. */
export const COMEX_CALENDARS = Object.freeze({
  GC: "/markets/metals/precious/gold/calendar",
  SI: "/markets/metals/precious/silver/calendar",
  HG: "/markets/metals/base/copper/calendar"
});

/** Fallback threshold-multiple edges when a ratio row carries no descriptor tiers. */
export const RATIO_TIERS = Object.freeze([4, 6, 8, 12]);

export const CORROBORATION_WINDOW_DAYS = 45;
export const MAX_INDEX_AGE_HALFLIVES = 3;
export const RATE_LIMIT = { windowMs: 60_000, max: 120 };

/** Live watchlist alerts fire at or above this derived strength (4 or 5 of 5). */
export const ALERT_MIN_STRENGTH = 4;
/** The strength at which an alert is `critical` rather than `high`. */
export const ALERT_CRITICAL_STRENGTH = 5;

/**
 * Paper ledger rules, pre-registered in ADR-0006 and never fitted to the data. A later change to
 * any of these must bump `LEDGER_RULES_VERSION` and restart the count.
 */
export const LEDGER_RULES_VERSION = "ledger-1";
export const LEDGER = {
  minAix: 58,
  bookSize: 10,
  notional: 100_000,
  // 15 bps round trip, charged once against each position's return: entry and exit together.
  costRate: 0.0015,
  horizons: [5, 20],
  benchmark: "SPY"
};

/**
 * The pre-registered read of ADR-0006, exactly: five thresholds at 60 trading days, then the kill
 * clock at 120. `thin_sample` is where a number is too small to lean on and must say so; it never
 * changes the verdict, only the label. `metric` names the number a threshold reads and `horizon`
 * the cohort table it comes from, so the read is not pinned to the 5-day horizon.
 */
export const LEDGER_SUCCESS = {
  window_days: 60,
  kill_days: 120,
  thin_sample: 30,
  thin_drawdown_days: 20,
  thresholds: [
    { id: "cohorts", label: "Closed 5-day cohorts", unit: "count", target: 150, comparator: ">=", metric: "cohorts", horizon: 5 },
    { id: "mean_excess", label: "Mean 5-day excess after costs", unit: "ratio", target: 0, comparator: ">", metric: "mean_excess", horizon: 5 },
    { id: "hit_rate", label: "Hit rate", unit: "ratio", target: 0.52, comparator: ">=", metric: "hit_rate", horizon: 5 },
    { id: "ic", label: "Information coefficient", unit: "ratio", target: 0.05, comparator: ">=", metric: "ic", horizon: 5 },
    { id: "portfolio_excess", label: "Portfolio excess after costs", unit: "ratio", target: 0, comparator: ">", metric: "portfolio_excess", horizon: 5 }
  ]
};

/**
 * The eleven broad GICS sectors the committed universe is attributed with. Sector keys in
 * `SECTOR_ETFS` are lower-cased; a name whose sector is not mapped still gets the SPY leg and says
 * the sector benchmark is missing.
 */
export const BROAD_SECTORS = [
  "Information technology",
  "Health care",
  "Financials",
  "Consumer discretionary",
  "Consumer staples",
  "Energy",
  "Utilities",
  "Industrials",
  "Communication services",
  "Real estate",
  "Materials"
];

export const SECTOR_ETFS = {
  // Broad GICS sectors, the live universe's attribution.
  "information technology": "XLK",
  "health care": "XLV",
  "financials": "XLF",
  "consumer discretionary": "XLY",
  "consumer staples": "XLP",
  "energy": "XLE",
  "utilities": "XLU",
  "industrials": "XLI",
  "communication services": "XLC",
  "real estate": "XLRE",
  "materials": "XLB",
  // Sub-industry keys the demo fixtures use.
  "semiconductors": "SMH",
  "solar": "TAN",
  "biotechnology": "XBI",
  "electrical equipment": "XLI",
  "engineering & construction": "XLI",
  "machinery": "XLI",
  "apparel": "XLY",
  "beverages": "XLP",
  "restaurants": "XLY",
  "fintech": "XLF",
  "banks": "XLF",
  "interactive media": "XLC",
  "software": "XLK",
  "oil & gas": "XLE"
};

/** True when `sector` is one of the broad GICS sectors the committed universe may carry. */
export function isBroadSector(sector) {
  const value = String(sector ?? "").trim().toLowerCase();
  return BROAD_SECTORS.some((broad) => broad.toLowerCase() === value);
}

/** The secondary benchmark for a sector, or null when the sector has no mapped ETF. */
export function sectorEtfFor(sector) {
  if (!sector) return null;
  return SECTOR_ETFS[String(sector).trim().toLowerCase()] ?? null;
}

/** Every benchmark symbol the ledger prices explicitly. */
export const BENCHMARK_SYMBOLS = [LEDGER.benchmark, ...new Set(Object.values(SECTOR_ETFS))];

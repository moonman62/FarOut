// Deterministic demo fixtures. Synthetic events on real tickers; real CIK/permalink shapes.
// Usage: pnpm seed  |  import { seed } from "./scripts/seed.js"

import { firstNoticeDay } from "../src/contracts.js";
import { openDb, getMeta, setMeta, transaction } from "../src/db.js";
import { previousTradingDay } from "../src/market-calendar.js";
import { DEMO_DB_PATH, FINRA_RATIO_TIERS, HOUSE_BAND_TIERS, KINDS, LENSES, METHODOLOGY_VERSION, RATIO_TIERS } from "../src/config.js";
import { fileURLToPath } from "node:url";

const SEED = 20261210;
const NOW = new Date("2026-12-10T00:00:00Z");
const PATH_DAYS = 70;
const DAY = 86_400_000;

export function mulberry32(a) {
  return function next() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const iso = (d) => d.toISOString().slice(0, 10);
const dateAgo = (days) => new Date(NOW.getTime() - Math.round(days) * DAY);
const edgar = (cik, type) => `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik}&type=${type}&dateb=&owner=include&count=40`;

const FUNDS = [
  { id: "fund-halcyon", name: "Halcyon Ridge Capital", role: "concentrated growth manager", org: "Halcyon Ridge", alpha: 0.82, hit: 0.71, n: 44, bio: "Six-position concentrated book; 71% of disclosed adds beat the sector over the following quarter." },
  { id: "fund-kestrel", name: "Kestrel Point", role: "crossover fund PM", org: "Kestrel Point", alpha: 0.74, hit: 0.65, n: 61, bio: "Mid-cap crossover fund; adds cluster before product cycles." },
  { id: "fund-tarn", name: "Tarn Capital", role: "contrarian manager", org: "Tarn Capital", alpha: 0.69, hit: 0.61, n: 38, bio: "Buys washed-out names; frequently early by a quarter." },
  { id: "fund-cedar", name: "Cedar Lane Partners", role: "activist-adjacent holder", org: "Cedar Lane", alpha: 0.62, hit: 0.57, n: 29, bio: "Takes 4–7% stakes and pushes for segment disclosure." },
  { id: "fund-blueslate", name: "Blue Slate Partners", role: "long-only PM", org: "Blue Slate", alpha: 0.66, hit: 0.6, n: 52, bio: "Quality-growth long only; low turnover." },
  { id: "fund-northgate", name: "Northgate Macro", role: "macro overlay manager", org: "Northgate", alpha: 0.58, hit: 0.54, n: 73, bio: "Top-down sector rotation with equity sleeves." },
  { id: "fund-ardent", name: "Ardent Growth Trust", role: "retail growth fund", org: "Ardent", alpha: 0.45, hit: 0.48, n: 112, bio: "Large, momentum-following; can be late." },
  { id: "fund-meridian", name: "Meridian Index", role: "index-plus manager", org: "Meridian", alpha: 0.38, hit: 0.44, n: 140, bio: "Benchmark-hugging; position changes carry little signal." }
];

const POLITICIANS = [
  { id: "pol-bell", name: "Rep. Marcus Bell", role: "Representative", org: "House", party: "R", chamber: "House", state: "TX", district: "07", bioguide: "B001300", committee: "Energy & Commerce", committees: [{ comcode: "EC00", name: "Energy & Commerce" }], alpha: 0.64, hit: 0.59, n: 33, bio: "Energy & Commerce; trades cluster in power and grid names." },
  { id: "pol-nakamura", name: "Rep. Grant Nakamura", role: "Representative", org: "House", party: "D", chamber: "House", state: "WA", district: "02", bioguide: "N000200", committee: "Energy & Commerce", committees: [{ comcode: "EC00", name: "Energy & Commerce" }], alpha: 0.61, hit: 0.56, n: 27, bio: "Sits on the energy subcommittee; filings often lag 40+ days." },
  { id: "pol-raman", name: "Rep. Priya Raman", role: "Representative", org: "House", party: "D", chamber: "House", state: "CA", district: "19", bioguide: "R000200", committee: "Financial Services", committees: [{ comcode: "FS00", name: "Financial Services" }], alpha: 0.58, hit: 0.53, n: 41, bio: "Financial Services; spouse trades regional banks." },
  { id: "pol-kessler", name: "Sen. Owen Kessler", role: "Senator", org: "Senate", party: "R", chamber: "Senate", state: "OK", district: "00", bioguide: "K000300", committee: "Armed Services", committees: [{ comcode: "AS00", name: "Armed Services" }], alpha: 0.55, hit: 0.51, n: 24, bio: "Defense and semiconductor supply chain focus." },
  { id: "pol-ortiz", name: "Sen. Lila Ortiz", role: "Senator", org: "Senate", party: "D", chamber: "Senate", state: "NM", district: "00", bioguide: "O000300", committee: "Commerce", committees: [{ comcode: "PW00", name: "Transportation & Infrastructure" }], alpha: 0.49, hit: 0.47, n: 36, bio: "Commerce, Science & Transportation." },
  { id: "pol-calloway", name: "Sen. Ruth Calloway", role: "Senator", org: "Senate", party: "I", chamber: "Senate", state: "WA", district: "00", bioguide: "C000300", committee: "Finance", committees: [{ comcode: "FS00", name: "Financial Services" }], alpha: 0.52, hit: 0.5, n: 19, bio: "Finance; disclosures frequently amended." },
  { id: "pol-unresolved", name: "Pappas, Chris (unmatched)", role: "Representative", org: "House", party: null, chamber: "House", state: "NH", district: "01", bioguide: null, committee: null, committees: [], alpha: 0.45, hit: 0.5, n: 0, status: "unresolved", queue_reason: "unmatched", bio: "Printed filer the official list did not match exactly; the rows wait in the identity queue." }
];

const ISSUERS = [
  { ticker: "NVDA", name: "Nvidia", sector: "Semiconductors", industry: "GPUs & accelerators", cik: "1045810", cap: 4.1e12, price: 178.4, float: 2.43e10, volume: 1.9e8, coverage: 58, heat: 0.92, drift: 0.0012, vol: 0.021,
    desc: "Accelerated computing platforms; demand concentrated in hyperscalers and sovereign AI programs.", tags: ["AI capex", "export controls"],
    insiders: [{ id: "ins-nvda-ceo", name: "Dana Hale", role: "CEO" }, { id: "ins-nvda-dir", name: "Ruben Sotelo", role: "Director" }, { id: "ins-nvda-cfo", name: "Mei Lindqvist", role: "CFO" }] },
  { ticker: "AMD", name: "Advanced Micro Devices", sector: "Semiconductors", industry: "CPUs & accelerators", cik: "0000002488", cap: 3.4e11, price: 201.6, float: 1.61e9, volume: 6.4e7, coverage: 47, heat: 0.74, drift: 0.0006, vol: 0.024,
    desc: "Server and client compute; second source for accelerator programs.", tags: ["AI capex"], insiders: [{ id: "ins-amd-ceo", name: "Vera Okafor", role: "CEO" }, { id: "ins-amd-dir", name: "Tim Sato", role: "Director" }] },
  { ticker: "AVGO", name: "Broadcom", sector: "Semiconductors", industry: "Custom silicon & networking", cik: "1730168", cap: 1.7e12, price: 352.1, float: 4.66e9, volume: 2.2e7, coverage: 39, heat: 0.66, drift: 0.0008, vol: 0.019,
    desc: "Custom ASICs, switching silicon and infrastructure software.", tags: ["AI capex", "custom ASIC"], insiders: [{ id: "ins-avgo-ceo", name: "Hollis Grant", role: "CEO" }, { id: "ins-avgo-dir", name: "Ana Petrov", role: "Director" }] },
  { ticker: "MRVL", name: "Marvell", sector: "Semiconductors", industry: "Data infrastructure silicon", cik: "1835632", cap: 9.8e10, price: 112.3, float: 8.5e8, volume: 1.8e7, coverage: 33, heat: 0.58, drift: -0.0007, vol: 0.026,
    desc: "Custom compute, optical and storage silicon for data centers.", tags: ["AI capex"], insiders: [{ id: "ins-mrvl-cfo", name: "Ivan Dorsey", role: "CFO" }, { id: "ins-mrvl-dir", name: "Priyanka Rao", role: "Director" }] },
  { ticker: "ON", name: "onsemi", sector: "Semiconductors", industry: "Power & analog", cik: "1097864", cap: 3.1e10, price: 72.8, float: 4.1e8, volume: 8.9e6, coverage: 28, heat: 0.34, drift: -0.0003, vol: 0.022,
    desc: "Power semiconductors for automotive and industrial end markets.", tags: ["autos", "industrial"], insiders: [{ id: "ins-on-ceo", name: "Bram de Vries", role: "CEO" }] },

  { ticker: "VST", name: "Vistra", sector: "Utilities", industry: "Merchant power", cik: "1692819", cap: 4.6e10, price: 137.9, float: 3.3e8, volume: 1.1e7, coverage: 24, heat: 0.71, drift: 0.0021, vol: 0.023,
    desc: "Merchant generation and retail supply; data-center PPAs in ERCOT and PJM.", tags: ["data center power", "PPA"], insiders: [{ id: "ins-vst-ceo", name: "Colleen Marsh", role: "CEO" }, { id: "ins-vst-dir", name: "Andre Boivin", role: "Director" }] },
  { ticker: "CEG", name: "Constellation Energy", sector: "Utilities", industry: "Nuclear generation", cik: "1868275", cap: 7.2e10, price: 231.5, float: 3.1e8, volume: 3.4e6, coverage: 26, heat: 0.63, drift: 0.0014, vol: 0.018,
    desc: "Largest US nuclear fleet; long-dated hyperscaler supply agreements.", tags: ["nuclear", "data center power"], insiders: [{ id: "ins-ceg-dir", name: "Sonia Whitfield", role: "Director" }] },
  { ticker: "FSLR", name: "First Solar", sector: "Solar", industry: "Thin-film modules", cik: "1274494", cap: 2.1e10, price: 196.2, float: 1.05e8, volume: 2.6e6, coverage: 30, heat: 0.41, drift: -0.0012, vol: 0.027,
    desc: "US-manufactured thin-film modules; sensitive to tariff and 45X policy.", tags: ["tariffs", "IRA"], insiders: [{ id: "ins-fslr-cfo", name: "Greta Mull", role: "CFO" }] },
  { ticker: "GEV", name: "GE Vernova", sector: "Electrical equipment", industry: "Grid & turbines", cik: "1996810", cap: 9.4e10, price: 344.7, float: 2.7e8, volume: 3.1e6, coverage: 31, heat: 0.55, drift: 0.0018, vol: 0.02,
    desc: "Grid equipment, gas turbines and wind; backlog tied to interconnection queues.", tags: ["grid buildout"], insiders: [{ id: "ins-gev-ceo", name: "Marta Lindgren", role: "CEO" }] },

  { ticker: "SRPT", name: "Sarepta Therapeutics", sector: "Biotechnology", industry: "Gene therapy", cik: "873303", cap: 1.1e10, price: 118.4, float: 9.1e7, volume: 2.2e6, coverage: 22, heat: 0.6, drift: 0.0031, vol: 0.036,
    desc: "DMD exon-skipping and gene therapy programs; binary regulatory exposure.", tags: ["FDA", "gene therapy"], insiders: [{ id: "ins-srpt-ceo", name: "Doug Frasier", role: "CEO" }, { id: "ins-srpt-cmo", name: "Amara Diop", role: "CMO" }, { id: "ins-srpt-dir", name: "Peter Vance", role: "Director" }] },
  { ticker: "VRTX", name: "Vertex Pharmaceuticals", sector: "Biotechnology", industry: "Small molecules", cik: "875320", cap: 1.2e11, price: 461.2, float: 2.55e8, volume: 1.3e6, coverage: 27, heat: 0.38, drift: 0.0004, vol: 0.016,
    desc: "CF franchise plus pain and kidney pipeline.", tags: ["pipeline"], insiders: [{ id: "ins-vrtx-ceo", name: "Reshma Patel", role: "CEO" }] },
  { ticker: "IONS", name: "Ionis Pharmaceuticals", sector: "Biotechnology", industry: "RNA therapeutics", cik: "874015", cap: 8.9e9, price: 61.7, float: 1.44e8, volume: 1.9e6, coverage: 17, heat: 0.29, drift: -0.0004, vol: 0.025,
    desc: "Antisense platform; partnered late-stage cardiometabolic assets.", tags: ["partnerships"], insiders: [{ id: "ins-ions-dir", name: "Hector Alvarez", role: "Director" }] },
  { ticker: "RARE", name: "Ultragenyx", sector: "Biotechnology", industry: "Rare disease", cik: "1515673", cap: 4.2e9, price: 47.3, float: 8.2e7, volume: 2.4e6, coverage: 14, heat: 0.26, drift: 0.0009, vol: 0.03,
    desc: "Rare metabolic and bone disease therapies.", tags: ["rare disease"], insiders: [{ id: "ins-rare-ceo", name: "Emil Sorensen", role: "CEO" }] },

  { ticker: "ETN", name: "Eaton", sector: "Electrical equipment", industry: "Power management", cik: "1551182", cap: 1.4e11, price: 352.9, float: 3.9e8, volume: 2.4e6, coverage: 29, heat: 0.44, drift: 0.0007, vol: 0.014,
    desc: "Electrical components and data-center power distribution.", tags: ["grid buildout", "data centers"], insiders: [{ id: "ins-etn-ceo", name: "Paulo Ferraz", role: "CEO" }] },
  { ticker: "PWR", name: "Quanta Services", sector: "Engineering & construction", industry: "Transmission & grid", cik: "1050915", cap: 5.7e10, price: 388.4, float: 1.45e8, volume: 1.1e6, coverage: 25, heat: 0.37, drift: 0.0015, vol: 0.018,
    desc: "Transmission, substation and renewable construction contractor.", tags: ["grid buildout"], insiders: [{ id: "ins-pwr-cfo", name: "Nadia Brooks", role: "CFO" }] },
  { ticker: "CAT", name: "Caterpillar", sector: "Machinery", industry: "Heavy equipment", cik: "18230", cap: 1.9e11, price: 412.6, float: 4.7e8, volume: 2.8e6, coverage: 24, heat: 0.33, drift: -0.0005, vol: 0.015,
    desc: "Construction and mining equipment; dealer inventory cyclical.", tags: ["industrial cycle"], insiders: [{ id: "ins-cat-cfo", name: "Dale Whitmore", role: "CFO" }] },

  { ticker: "COST", name: "Costco", sector: "Consumer staples", industry: "Warehouse retail", cik: "909832", cap: 4.3e11, price: 968.1, float: 4.43e8, volume: 1.9e6, coverage: 32, heat: 0.3, drift: 0.0005, vol: 0.011,
    desc: "Membership warehouse retail; high renewal rates.", tags: ["defensive"], insiders: [{ id: "ins-cost-dir", name: "Elaine Cho", role: "Director" }] },
  { ticker: "LULU", name: "Lululemon", sector: "Apparel", industry: "Athleisure", cik: "1397187", cap: 4.1e10, price: 318.7, float: 1.14e8, volume: 2.5e6, coverage: 28, heat: 0.5, drift: -0.0016, vol: 0.024,
    desc: "Premium athletic apparel; US traffic soft, international growth.", tags: ["consumer"], insiders: [{ id: "ins-lulu-cfo", name: "Marta Oyelaran", role: "CFO" }, { id: "ins-lulu-dir", name: "Bo Chen", role: "Director" }] },
  { ticker: "CELH", name: "Celsius", sector: "Beverages", industry: "Functional energy", cik: "1341766", cap: 1.3e10, price: 52.4, float: 2.1e8, volume: 7.4e6, coverage: 21, heat: 0.47, drift: -0.0022, vol: 0.035,
    desc: "Energy drinks; distribution transition and share-shift risk.", tags: ["consumer", "distribution"], insiders: [{ id: "ins-celh-cfo", name: "Jared Voss", role: "CFO" }, { id: "ins-celh-dir", name: "Sasha Ilic", role: "Director" }] },
  { ticker: "DPZ", name: "Domino's", sector: "Restaurants", industry: "Quick service", cik: "1286681", cap: 1.6e10, price: 448.2, float: 3.3e7, volume: 7.1e5, coverage: 23, heat: 0.27, drift: 0.0009, vol: 0.016,
    desc: "Global pizza franchisor; US delivery mix recovery.", tags: ["franchise"], insiders: [{ id: "ins-dpz-ceo", name: "Russell Ibe", role: "CEO" }] },

  { ticker: "SOFI", name: "SoFi Technologies", sector: "Fintech", industry: "Digital banking", cik: "1818874", cap: 2.4e10, price: 21.7, float: 9.9e8, volume: 4.6e7, coverage: 19, heat: 0.66, drift: 0.0011, vol: 0.033,
    desc: "Digital consumer bank; loan growth funded by deposits.", tags: ["rate sensitive"], insiders: [{ id: "ins-sofi-ceo", name: "Anthony Neri", role: "CEO" }] },
  { ticker: "WAL", name: "Western Alliance Bancorp", sector: "Banks", industry: "Regional bank", cik: "1212545", cap: 1.1e10, price: 88.3, float: 1.05e8, volume: 1.7e6, coverage: 18, heat: 0.39, drift: -0.0018, vol: 0.028,
    desc: "Commercial real estate-weighted regional bank.", tags: ["CRE", "regional banks"], insiders: [{ id: "ins-wal-cfo", name: "Arun Mehta", role: "CFO" }] },

  { ticker: "META", name: "Meta Platforms", sector: "Interactive media", industry: "Social & ads", cik: "1326801", cap: 1.5e12, price: 611.3, float: 2.05e9, volume: 1.3e7, coverage: 54, heat: 0.78, drift: 0.0006, vol: 0.016,
    desc: "Ad-funded social graph; capex-heavy AI infrastructure.", tags: ["AI capex", "ads"], insiders: [{ id: "ins-meta-dir", name: "Gloria Kwan", role: "Director" }] },
  { ticker: "MSFT", name: "Microsoft", sector: "Software", industry: "Cloud & productivity", cik: "789019", cap: 3.7e12, price: 493.8, float: 7.4e9, volume: 2.1e7, coverage: 61, heat: 0.7, drift: 0.0004, vol: 0.012,
    desc: "Azure, productivity and AI copilots.", tags: ["cloud", "AI capex"], insiders: [{ id: "ins-msft-dir", name: "Ellis Tran", role: "Director" }] },
  { ticker: "GOOGL", name: "Alphabet", sector: "Interactive media", industry: "Search & cloud", cik: "1652044", cap: 2.9e12, price: 241.7, float: 5.8e9, volume: 2.8e7, coverage: 57, heat: 0.75, drift: 0.0005, vol: 0.015,
    desc: "Search, YouTube and Google Cloud; antitrust remedies pending.", tags: ["antitrust", "AI capex"], insiders: [{ id: "ins-googl-dir", name: "Samir Haddad", role: "Director" }] },

  { ticker: "OXY", name: "Occidental Petroleum", sector: "Oil & gas", industry: "E&P", cik: "797468", cap: 4.9e10, price: 48.9, float: 7.2e8, volume: 1.1e7, coverage: 21, heat: 0.31, drift: -0.0009, vol: 0.019,
    desc: "Permian E&P and OxyChem; debt reduction priority.", tags: ["oil"], insiders: [{ id: "ins-oxy-ceo", name: "Vicki Albright", role: "CEO" }] }
];

const WATCH = ["NVDA", "VST", "WAL"];

// entry: { actor | null, kind, dir, strength, daysAgo, lag, crowd, detail, title?, excerpt?, status? }
function stories() {
  return [
    { ticker: "NVDA", signals: [
      { actor: "ins-nvda-dir", kind: "open_market_buy", dir: "bullish", strength: 4, daysAgo: 6, lag: 2, crowd: 0.42, detail: "First director purchase since September; executed in two clips after a 9% drawdown.", excerpt: "Acquired 12,400 shares at $171.20. Direct holdings after: 48,900." },
      { actor: "fund-halcyon", kind: "new_position", dir: "bullish", strength: 5, daysAgo: 3, lag: 46, crowd: 0.35, detail: "New 1.2% position disclosed in the Q3 filing; the fund has not held the name before.", excerpt: "Manager reports 2,910,000 shares; prior quarter 0." },
      { actor: null, kind: "risk_factor_removed", dir: "bullish", strength: 3, daysAgo: 9, lag: 2, crowd: 0.55, detail: "The 10-Q drops the licensing-review risk paragraph present in the prior two quarters.", excerpt: "Prior: '…licensing approvals may delay shipments.' Absent this quarter." },
      { actor: null, kind: "options_skew_bullish", dir: "bullish", strength: 3, daysAgo: 1, lag: 1, crowd: 0.6, ratio: 3.1, detail: "25-delta call skew flipped positive for the first time in five weeks.", excerpt: "25-delta risk reversal +0.8 vol; prior −0.4." },
      { actor: "ins-nvda-cfo", kind: "plan_exit", dir: "bearish", strength: 2, daysAgo: 14, lag: 2, crowd: 0.7, detail: "Scheduled 10b5-1 sale inside an active plan.", excerpt: "Sold 8,000 shares at $182.05 under a March 2026 plan." }
    ] },
    { ticker: "VST", signals: [
      { actor: "ins-vst-ceo", kind: "cluster_buy", dir: "bullish", strength: 5, daysAgo: 5, lag: 2, crowd: 0.16, detail: "CEO adds 24,000 shares, the largest open-market purchase of her tenure.", excerpt: "Acquired 24,000 shares at $129.40. Holdings after: 311,000." },
      { actor: "ins-vst-dir", kind: "open_market_buy", dir: "bullish", strength: 4, daysAgo: 4, lag: 2, crowd: 0.14, detail: "Second director buys within 48 hours of the CEO.", excerpt: "Acquired 6,500 shares at $131.10. Holdings after: 27,400." },
      { actor: "pol-bell", kind: "committee_adjacent_buy", dir: "bullish", strength: 4, daysAgo: 11, lag: 47, crowd: 0.21, accession: "20030001", relationship: "spouse", amount_low: 50_001, amount_high: 100_000, fit: 1, detail: "Energy & Commerce member reports a $50k–$100k spouse purchase; disclosure landed 47 days after the trade.", excerpt: "Spouse purchase, 11 Nov. Filed under a periodic transaction report." },
      { actor: "pol-bell", kind: "late_disclosure", dir: "bullish", strength: 4, daysAgo: 11, lag: 47, crowd: 0.21, accession: "20030001", relationship: "spouse", amount_low: 50_001, amount_high: 100_000, fit: 1, title: "Rep. Marcus Bell files a late disclosure", detail: "Filed 47 days after the statutory due date; the spouse trade itself is 58 days old.", excerpt: "Late PTR covering the 11 Nov spouse purchase." },
      { actor: null, kind: "risk_factor_removed", dir: "bullish", strength: 4, daysAgo: 7, lag: 3, crowd: 0.28, detail: "8-K removes the 'no executed data-center PPA' caveat and adds two named counterparties.", excerpt: "Item 1.01 excerpt: '…two long-dated PPAs executed with investment-grade counterparties.'" },
      { actor: null, kind: "options_skew_bullish", dir: "bullish", strength: 3, daysAgo: 2, lag: 1, crowd: 0.31, ratio: 3.1, detail: "Call volume 3.1× the 20-day median, skewing to the January expiry.", excerpt: "Call/put volume 3.1:1; January 150 calls most active." },
      { actor: "fund-ardent", kind: "position_increase", dir: "bullish", strength: 2, daysAgo: 22, lag: 45, crowd: 0.5, detail: "Momentum fund adds 18% to an existing position.", excerpt: "Manager reports 1.9M shares, up from 1.6M." }
    ] },
    { ticker: "WAL", signals: [
      { actor: "pol-raman", kind: "committee_adjacent_sell", dir: "bearish", strength: 4, daysAgo: 8, lag: 47, crowd: 0.33, accession: "20030002", relationship: "spouse", amount_low: 100_001, amount_high: 250_000, fit: 1, detail: "Financial Services member's spouse sold a $100k–$250k block ahead of the CRE guidance cut.", excerpt: "Spouse sale, 26 Oct. Filed 9 Dec under a periodic transaction report." },
      { actor: "pol-raman", kind: "late_disclosure", dir: "bearish", strength: 4, daysAgo: 8, lag: 47, crowd: 0.33, accession: "20030002", relationship: "spouse", amount_low: 100_001, amount_high: 250_000, fit: 1, title: "Rep. Priya Raman files a late disclosure", detail: "Filed 47 days after the statutory due date; the spouse sale itself is 55 days old.", excerpt: "Late PTR covering the 26 Oct spouse sale." },
      { actor: "pol-unresolved", kind: "committee_adjacent_buy", dir: "bullish", strength: 3, daysAgo: 13, lag: 10, crowd: 0.4, accession: "20030004", relationship: "self", amount_low: 1_001, amount_high: 15_000, fit: 1, detail: "Printed filer with no exact official match; the row waits in the identity queue.", excerpt: "Purchase $1k–$15k; printed state NH-01." },
      { actor: null, kind: "short_interest_surge", dir: "bearish", strength: 4, daysAgo: 5, lag: 15, crowd: 0.4, ratio: 1.9, days_to_cover: 4.9, detail: "Settlement-date short interest up 38% in one cycle; days-to-cover 4.9.", excerpt: "Short interest 9.8M shares, prior 7.1M. Days to cover 4.9." },
      { actor: null, kind: "risk_factor_added", dir: "bearish", strength: 4, daysAgo: 12, lag: 2, crowd: 0.46, detail: "10-Q adds a CRE office maturity-wall paragraph and a new sub-limit disclosure.", excerpt: "New risk: '…$1.4B of office CRE maturities in the next four quarters.'" },
      { actor: "ins-wal-cfo", kind: "open_market_buy", dir: "bullish", strength: 2, daysAgo: 17, lag: 2, crowd: 0.58, detail: "Small CFO purchase, the only insider buy this quarter.", excerpt: "Acquired 1,500 shares at $91.20." }
    ] },
    { ticker: "SRPT", signals: [
      { actor: "ins-srpt-ceo", kind: "cluster_buy", dir: "bullish", strength: 5, daysAgo: 21, lag: 2, crowd: 0.78, detail: "CEO and two officers buy ahead of the advisory committee date; the stock has since run.", excerpt: "Acquired 40,000 shares at $98.30." },
      { actor: "ins-srpt-cmo", kind: "open_market_buy", dir: "bullish", strength: 4, daysAgo: 20, lag: 2, crowd: 0.8, detail: "CMO adds a first open-market position.", excerpt: "Acquired 7,200 shares at $101.10." },
      { actor: "ins-srpt-dir", kind: "open_market_buy", dir: "bullish", strength: 3, daysAgo: 19, lag: 3, crowd: 0.82, detail: "Director follows; same week, same thesis.", excerpt: "Acquired 3,000 shares at $104.00." },
      { actor: null, kind: "options_skew_bullish", dir: "bullish", strength: 3, daysAgo: 16, lag: 1, crowd: 0.85, ratio: 2.4, detail: "Front-month calls still bid, but skew is below the pre-run peak.", excerpt: "Risk reversal +0.5, peaked at +1.6 on day 2 of the run." }
    ] },
    { ticker: "FSLR", signals: [
      { actor: null, kind: "risk_factor_added", dir: "bearish", strength: 4, daysAgo: 10, lag: 2, crowd: 0.38, detail: "8-K adds a new tariff-remedy exposure paragraph naming two supplier countries.", excerpt: "New: '…countervailing duties on imported glass substrates may raise unit cost 4–6%.'" },
      { actor: null, kind: "short_interest_surge", dir: "bearish", strength: 3, daysAgo: 4, lag: 15, crowd: 0.44, ratio: 1.05, days_to_cover: 6.2, detail: "Short interest up 21% and days-to-cover above 6.", excerpt: "Short interest 12.4M shares, prior 10.2M." },
      { actor: "ins-fslr-cfo", kind: "open_market_buy", dir: "bullish", strength: 2, daysAgo: 13, lag: 2, crowd: 0.5, detail: "Small CFO buy does not offset the policy read.", excerpt: "Acquired 2,000 shares at $203.50." }
    ] },
    { ticker: "CELH", signals: [
      { actor: "ins-celh-cfo", kind: "plan_exit", dir: "bearish", strength: 4, daysAgo: 12, lag: 2, crowd: 0.55, detail: "CFO sells 60% of direct holdings under a plan adopted in June.", excerpt: "Sold 44,000 shares at $56.10. Direct holdings after: 29,000." },
      { actor: null, kind: "guidance_tone_shift", dir: "bearish", strength: 4, daysAgo: 15, lag: 1, crowd: 0.62, detail: "10-Q swaps 'expect' for 'target' on shelf-space gains and adds a distributor-transition caveat.", excerpt: "Prior: 'we expect to expand shelf space.' Now: 'we target… subject to transition risk.'" },
      { actor: null, kind: "short_interest_surge", dir: "bearish", strength: 3, daysAgo: 6, lag: 15, crowd: 0.68, ratio: 1.35, days_to_cover: 999.99, detail: "Short interest +27%, but the stock already broke down.", excerpt: "Short interest 31.2M shares, prior 24.6M." }
    ] },
    { ticker: "PWR", signals: [
      { actor: "fund-kestrel", kind: "position_increase", dir: "bullish", strength: 4, daysAgo: 7, lag: 45, crowd: 0.24, detail: "Fund adds 34% to a position that was opened last quarter.", excerpt: "Manager reports 1.05M shares, up from 780k." },
      { actor: null, kind: "segment_disclosure_shift", dir: "bullish", strength: 3, daysAgo: 18, lag: 2, crowd: 0.3, detail: "10-Q splits the transmission segment out of 'electric power' for the first time.", excerpt: "New segment table: Transmission $1.7B, prior combined $2.9B." },
      { actor: null, kind: "unusual_call_volume", dir: "bullish", strength: 3, daysAgo: 2, lag: 1, crowd: 0.26, ratio: 4.2, detail: "December 400 calls trade 4.2× normal with rising open interest.", excerpt: "4,100 contracts, OI +2,300." }
    ] },
    { ticker: "GEV", signals: [
      { actor: "fund-cedar", kind: "new_position", dir: "bullish", strength: 4, daysAgo: 9, lag: 45, crowd: 0.29, detail: "Activist-adjacent fund opens a 0.8% stake; no letter filed yet.", excerpt: "Manager reports 2.1M shares; prior 0." },
      { actor: null, kind: "customer_concentration", dir: "neutral", strength: 3, daysAgo: 16, lag: 2, crowd: 0.35, detail: "Top-customer disclosure rises to 19% of backlog from 13% — growth and concentration at once.", excerpt: "Largest customer 19% of backlog (prior 13%)." },
      { actor: null, kind: "unusual_call_volume", dir: "bullish", strength: 4, daysAgo: 3, lag: 1, crowd: 0.32, ratio: 5.6, detail: "January 360 calls active at 5.6× median; skew improves.", excerpt: "5.9k contracts, put/call 0.42." }
    ] },
    { ticker: "CEG", signals: [
      { actor: "ins-ceg-dir", kind: "open_market_buy", dir: "bullish", strength: 3, daysAgo: 19, lag: 2, crowd: 0.48, detail: "Director adds after the nuclear PPA announcement sell-the-news dip.", excerpt: "Acquired 1,200 shares at $221.80." },
      { actor: "fund-blueslate", kind: "position_increase", dir: "bullish", strength: 3, daysAgo: 18, lag: 45, crowd: 0.45, detail: "Long-only fund adds 11%.", excerpt: "Manager reports 3.4M shares, up from 3.06M." },
      { actor: "pol-nakamura", kind: "committee_adjacent_buy", dir: "bullish", strength: 3, daysAgo: 12, lag: 35, crowd: 0.3, accession: "20030003", relationship: "self", amount_low: 15_001, amount_high: 50_000, fit: 1, detail: "Energy & Commerce member reports a nuclear-supply purchase 35 days late.", excerpt: "Purchase $15k–$50k, filed 35 days after the trade." }
    ] },
    { ticker: "ETN", signals: [
      { actor: "ins-etn-ceo", kind: "open_market_buy", dir: "bullish", strength: 3, daysAgo: 24, lag: 2, crowd: 0.52, detail: "CEO buy after a guidance-driven de-rating.", excerpt: "Acquired 4,000 shares at $341.20." },
      { actor: null, kind: "segment_disclosure_shift", dir: "bullish", strength: 2, daysAgo: 27, lag: 2, crowd: 0.5, detail: "Data-center revenue now called out separately in the supplement.", excerpt: "New line: data-center sales $410M, +61% y/y." }
    ] },
    { ticker: "RARE", signals: [
      { actor: "ins-rare-ceo", kind: "open_market_buy", dir: "bullish", strength: 4, daysAgo: 33, lag: 2, crowd: 0.36, detail: "CEO buys a first tranche after the phase-3 miss; no follow-up yet.", excerpt: "Acquired 18,000 shares at $44.90." },
      { actor: null, kind: "risk_factor_removed", dir: "bullish", strength: 3, daysAgo: 29, lag: 2, crowd: 0.4, detail: "10-Q removes the going-concern-adjacent financing paragraph.", excerpt: "Prior financing-risk paragraph absent this quarter." }
    ] },
    { ticker: "META", signals: [
      { actor: "pol-kessler", kind: "committee_adjacent_buy", dir: "bullish", strength: 3, daysAgo: 6, lag: 21, crowd: 0.72, accession: "20030005", relationship: "self", amount_low: 15_001, amount_high: 50_000, fit: 1, detail: "Armed Services senator buys; the committee has no jurisdiction over interactive media, so it is a non-fit.", excerpt: "Purchase $15k–$50k, filed 21 days late." },
      { actor: null, kind: "options_skew_bullish", dir: "bullish", strength: 3, daysAgo: 2, lag: 1, crowd: 0.75, ratio: 2.2, detail: "Skew improves into the print but positioning is already one-sided.", excerpt: "Risk reversal +0.6 from −0.2." },
      { actor: "ins-meta-dir", kind: "open_market_sell", dir: "bearish", strength: 2, daysAgo: 20, lag: 2, crowd: 0.7, detail: "Director trims 8% of holdings.", excerpt: "Sold 5,000 shares at $604.10." }
    ] },
    { ticker: "LULU", signals: [
      { actor: "ins-lulu-cfo", kind: "plan_exit", dir: "bearish", strength: 3, daysAgo: 15, lag: 2, crowd: 0.5, detail: "CFO plan sale at the top of the recent range.", excerpt: "Sold 6,500 shares at $327.40." },
      { actor: null, kind: "mdna_hedge_added", dir: "bearish", strength: 4, daysAgo: 11, lag: 1, crowd: 0.55, detail: "MD&A adds 'promotional intensity' and 'US traffic softness' qualifiers.", excerpt: "New: '…elevated promotional intensity could pressure product margin.'" },
      { actor: null, kind: "options_skew_bearish", dir: "bearish", strength: 3, daysAgo: 4, lag: 1, crowd: 0.52, ratio: 2.7, detail: "Puts bid at the front expiry; skew −0.9.", excerpt: "Put/call volume 1.7, 25-delta RR −0.9." }
    ] },
    { ticker: "GOOGL", signals: [
      { actor: "fund-northgate", kind: "position_exit", dir: "bearish", strength: 4, daysAgo: 6, lag: 45, crowd: 0.6, detail: "Macro fund exits an index-adjacent sleeve position.", excerpt: "Manager reports 0 shares, prior 1.4M." },
      { actor: null, kind: "risk_factor_added", dir: "bearish", strength: 3, daysAgo: 14, lag: 2, crowd: 0.58, detail: "10-Q adds a remedies-compliance cost paragraph.", excerpt: "New: '…compliance with search remedies may increase opex.'" },
      { actor: "pol-ortiz", kind: "committee_adjacent_sell", dir: "bearish", strength: 2, daysAgo: 9, lag: 19, crowd: 0.65, detail: "Commerce senator trims a small block.", excerpt: "Sale $1k–$15k, filed 19 days late." }
    ] },
    { ticker: "SOFI", signals: [
      { actor: "pol-calloway", kind: "committee_adjacent_sell", dir: "bearish", strength: 3, daysAgo: 13, lag: 41, crowd: 0.5, detail: "Finance Committee senator's spouse sells after the deposit-cost guidance cut.", excerpt: "Spouse sale $15k–$50k, filed 41 days late." },
      { actor: null, kind: "options_skew_bearish", dir: "bearish", strength: 3, daysAgo: 3, lag: 1, crowd: 0.62, ratio: 3.4, detail: "Put skew steepens ahead of the deposit update.", excerpt: "25-delta RR −1.1, prior −0.3." },
      { actor: "ins-sofi-ceo", kind: "open_market_buy", dir: "bullish", strength: 2, daysAgo: 21, lag: 2, crowd: 0.64, detail: "CEO adds a small block.", excerpt: "Acquired 20,000 shares at $22.90." }
    ] },
    { ticker: "DPZ", signals: [
      { actor: "fund-tarn", kind: "new_position", dir: "bullish", strength: 4, daysAgo: 8, lag: 45, crowd: 0.18, detail: "Contrarian fund opens a position while delivery sentiment is poor.", excerpt: "Manager reports 310k shares; prior 0." },
      { actor: null, kind: "guidance_tone_shift", dir: "bullish", strength: 2, daysAgo: 22, lag: 1, crowd: 0.22, detail: "10-Q raises the net-store-growth target language from 'flat' to 'positive'.", excerpt: "Now: 'we expect positive US net store growth.'" }
    ] },
    { ticker: "MRVL", signals: [
      { actor: "ins-mrvl-cfo", kind: "plan_exit", dir: "bearish", strength: 3, daysAgo: 10, lag: 2, crowd: 0.45, detail: "CFO sells into the custom-silicon strength.", excerpt: "Sold 18,000 shares at $118.60." },
      { actor: null, kind: "guidance_tone_shift", dir: "bearish", strength: 3, daysAgo: 12, lag: 1, crowd: 0.5, detail: "Outlook language moves from 'accelerating' to 'ramping through the year'.", excerpt: "Prior 'accelerating demand'; now 'ramping'." },
      { actor: "fund-ardent", kind: "position_increase", dir: "bullish", strength: 2, daysAgo: 23, lag: 45, crowd: 0.55, detail: "Momentum fund adds 9%.", excerpt: "Manager reports 2.2M shares, up from 2.0M." }
    ] },
    { ticker: "IONS", signals: [
      { actor: "fund-meridian", kind: "position_exit", dir: "bearish", strength: 2, daysAgo: 16, lag: 45, crowd: 0.35, detail: "Index-plus fund drops the name after a rebalance.", excerpt: "Manager reports 0 shares, prior 900k." },
      { actor: null, kind: "risk_factor_added", dir: "bearish", strength: 3, daysAgo: 25, lag: 2, crowd: 0.4, detail: "10-Q adds partner-manufacturing disruption language.", excerpt: "New: 'single-source manufacturing for partner programs.'" },
      { actor: "ins-ions-dir", kind: "open_market_buy", dir: "bullish", strength: 2, daysAgo: 30, lag: 2, crowd: 0.45, detail: "Director adds a small block on weakness.", excerpt: "Acquired 5,000 shares at $58.40." }
    ] },
    { ticker: "OXY", signals: [
      { actor: "ins-oxy-ceo", kind: "open_market_buy", dir: "bullish", strength: 2, daysAgo: 34, lag: 2, crowd: 0.6, detail: "CEO adds after the Permian guidance cut.", excerpt: "Acquired 10,000 shares at $47.80." },
      { actor: null, kind: "short_interest_drop", dir: "bullish", strength: 2, daysAgo: 9, lag: 15, crowd: 0.58, ratio: 1.45, days_to_cover: 3.2, detail: "Short interest down 9%.", excerpt: "Short interest 28.1M, prior 30.9M." }
    ] },
    { ticker: "CAT", signals: [
      { actor: "ins-cat-cfo", kind: "plan_exit", dir: "bearish", strength: 2, daysAgo: 28, lag: 2, crowd: 0.35, detail: "CFO scheduled sale; dealer inventory unchanged.", excerpt: "Sold 9,000 shares at $419.30." }
    ] },
    { ticker: "COST", signals: [
      { actor: "fund-blueslate", kind: "position_increase", dir: "bullish", strength: 2, daysAgo: 17, lag: 45, crowd: 0.55, detail: "Long-only fund adds 4% to a core holding.", excerpt: "Manager reports 1.2M shares, up from 1.15M." }
    ] },
    { ticker: "MSFT", signals: [
      { actor: "ins-msft-dir", kind: "open_market_buy", dir: "bullish", strength: 2, daysAgo: 26, lag: 2, crowd: 0.7, detail: "Routine director buy; no change in stance.", excerpt: "Acquired 1,000 shares at $488.90." }
    ] },
    { ticker: "AVGO", signals: [
      { actor: "fund-kestrel", kind: "position_increase", dir: "bullish", strength: 3, daysAgo: 12, lag: 45, crowd: 0.5, detail: "Fund adds 15% to a core custom-ASIC position.", excerpt: "Manager reports 640k shares, up from 555k." },
      { actor: null, kind: "risk_factor_added", dir: "bearish", strength: 2, daysAgo: 20, lag: 2, crowd: 0.45, detail: "10-Q adds customer-concentration detail on two hyperscalers.", excerpt: "Top two customers 41% of revenue." }
    ] },
    { ticker: "VRTX", signals: [
      { actor: "ins-vrtx-ceo", kind: "open_market_buy", dir: "bullish", strength: 3, daysAgo: 31, lag: 2, crowd: 0.55, detail: "CEO adds after the pain-program data, but 31 days have passed.", excerpt: "Acquired 2,500 shares at $444.20." },
      { actor: null, kind: "risk_factor_removed", dir: "bullish", strength: 2, daysAgo: 26, lag: 2, crowd: 0.5, detail: "10-Q drops the pain-program enrollment caveat.", excerpt: "Caveat absent this quarter." }
    ] },
    { ticker: "AMD", signals: [
      { actor: "ins-amd-dir", kind: "open_market_sell", dir: "bearish", strength: 2, daysAgo: 5, lag: 2, crowd: 0.7, detail: "Director trims 12% of holdings after the run.", excerpt: "Sold 15,000 shares at $207.80." },
      { actor: "ins-amd-ceo", kind: "option_exercise_hold", dir: "neutral", strength: 2, daysAgo: 23, lag: 2, crowd: 0.6, detail: "CEO exercises and holds; no sale.", excerpt: "Exercised 40,000 options at $61.00; no shares sold." }
    ] },
    { ticker: "ON", signals: [
      { actor: null, kind: "short_interest_drop", dir: "bullish", strength: 2, daysAgo: 15, lag: 15, crowd: 0.3, ratio: 1.7, days_to_cover: 2.4, detail: "Short interest down 14% from a high base.", excerpt: "Short interest 18.2M, prior 21.2M." }
    ] }
  ];
}

const SOURCES = {
  sec_form4: { kind: "sec_form4", q: 1.0, ref: "Form 4 — accession {acc}" },
  sec_13f: { kind: "sec_13f", q: 0.95, ref: "Form 13F-HR — Q3 2026, accession {acc}" },
  house: { kind: "house_stock_act", q: 0.9, ref: "Periodic transaction report — filed {obs}" },
  senate: { kind: "senate_stock_act", q: 0.9, ref: "Periodic transaction report — filed {obs}" },
  sec_8k: { kind: "sec_8k", q: 0.97, ref: "Form 8-K — accession {acc}" },
  sec_10q: { kind: "sec_10q", q: 0.96, ref: "Form 10-Q — accession {acc}" },
  finra: { kind: "finra_short_interest", q: 0.85, ref: "FINRA equity short interest, settlement {obs}" },
  options: { kind: "exchange_options_summary", q: 0.8, ref: "Consolidated options summary, {obs}" }
};

const sourceFor = (kind, actor) => {
  if (["open_market_buy", "open_market_sell", "cluster_buy", "plan_exit", "option_exercise_hold"].includes(kind)) return "sec_form4";
  if (["new_position", "position_increase", "position_exit"].includes(kind)) return "sec_13f";
  if (["committee_adjacent_buy", "committee_adjacent_sell", "late_disclosure"].includes(kind)) {
    return actor?.org === "Senate" ? "senate" : "house";
  }
  if (["short_interest_surge", "short_interest_drop"].includes(kind)) return "finra";
  if (kind === "options_skew_bearish" || kind === "options_skew_bullish" || kind === "unusual_call_volume") return "options";
  if (kind === "risk_factor_added" || kind === "risk_factor_removed" || kind === "customer_concentration") return "sec_8k";
  return "sec_10q";
};

const sourceIdFor = (source) => source === "house" ? "house-ptr"
  : source === "senate" ? "senate-efd"
    : source === "finra" ? "finra-short"
      : source === "options" ? "occ-options" : "sec-form4";

const sourceUrl = (source, issuer, actor) => {
  switch (source) {
    case "sec_form4": return edgar(issuer.cik, "4");
    case "sec_13f": return edgar(issuer.cik, "13F-HR");
    case "house": return "https://disclosures-clerk.house.gov/FinancialDisclosure";
    case "senate": return "https://efdsearch.senate.gov/search/home/";
    case "sec_8k": return edgar(issuer.cik, "8-K");
    case "sec_10q": return edgar(issuer.cik, "10-Q");
    case "finra": return "https://www.finra.org/finra-data/browse-catalog/equity-short-interest";
    default: return "https://www.cboe.com/us/options/market_statistics/";
  }
};

/**
 * The futures desk: three COMEX months, one squeeze told in full, one flat, one withdrawal. Dates
 * derive from the fixture epoch, so a reseed moves the story with it and stays deterministic.
 */
const FUTURES_PARAMS = {
  registered_cover_low: [10, 0.08], registered_withdrawal_surge: [12, 0.06],
  notice_unstopped: [6, 0.09], notice_queue_build: [6, 0.09],
  dealer_net_short_extreme: [14, 0.07], managed_money_net_long_extreme: [14, 0.06],
  open_interest_surge: [10, 0.06]
};
const earlyTiers = () => [1, 1.5, 2, 3, 4];

function seedFutures(db, now) {
  const day = (back) => iso(dateAgo(back));
  const delivery = new Date(now.getTime() + 40 * DAY);
  const monthCode = "FGHJKMNQUVXZ"[delivery.getUTCMonth()];
  const month = `${monthCode}${String(delivery.getUTCFullYear()).slice(2)}`;
  const firstNotice = day(-5);
  const contracts = { SI: "Silver", GC: "Gold", HG: "Copper" };

  const stub = (root) => {
    const key = `${root}${month}`;
    db.prepare(`INSERT INTO issuers(ticker,name,sector,industry,cik,market_cap,float_shares,avg_volume,
        price,price_5d_ago,description,subject_class,contract_root,contract_month,contract_first_notice_day)
      VALUES(?,?,'Futures',?,'',0,0,0,0,0,'A COMEX delivery month, not an issuer.','contract',?,?,?)`)
      .run(key, `${contracts[root]} ${delivery.toLocaleString("en-US", { month: "long", timeZone: "UTC" })} ${delivery.getUTCFullYear()}`,
        contracts[root], root, month, firstNoticeDay(key, { previousTradingDay }));
    return key;
  };

  const save = (ticker, { kind, day: on, ratio, title, detail, sourceKind }) => {
    const tiers = earlyTiers();
    const strength = Math.min(5, 1 + tiers.filter((edge) => ratio >= edge).length);
    db.prepare(`INSERT INTO signals(external_id,ticker,lens,kind,direction,title,detail,strength,informed_at,
        observed_at,source_kind,source_ref,source_url,excerpt,provenance_quality,crowding,price_at_disclosure,
        source,as_of,source_id,eligibility_rule,expected_move,lag_kind,strength_model,half_life_days,
        ratio,ratio_tiers_json,publication_date,anticipatory)
      VALUES(?,?,'futures',?,'bullish',?,?,?,?,?,?,?,?,'{}',0.95,0.1,0,?,?,?, 'always',?,'snapshot','ratio_tiers',?,?,?,?,?)`)
      .run(`${kind}|${ticker}|${on}`, ticker, kind, title, detail, strength, on, `${on}T22:00:00.000Z`,
        sourceKind, `${ticker} ${on}`, "https://www.cmegroup.com/delivery_reports/", "demo", now.toISOString(),
        sourceKind === "comex_notice" ? "comex-notices" : sourceKind === "cftc_cot" ? "cftc-cot" : "comex-registrar", FUTURES_PARAMS[kind][1],
        FUTURES_PARAMS[kind][0], ratio, JSON.stringify(tiers), on,
        sourceKind === "comex_registrar" || sourceKind === "cftc_cot" ? 1 : 0);
  };

  // Cohort history: a flat, mild book per root, weekly, old enough to be behind the authored signal.
  // Fourteen percent of open interest is nothing special; the silver read below is twice that.
  const cohortHistory = (root, oi) => {
    for (let week = 120; week >= 20; week--) {
      const on = day(week * 7);
      for (const [category, long, short] of [["swap", 0.43, 0.57], ["m_money", 0.57, 0.43]]) {
        db.prepare(`INSERT INTO cot_observation(root,report_date,category,long,short,oi,units)
          VALUES(?,?,?,?,?,?,'contracts')`)
          .run(root, on, category, Math.round(oi * long), Math.round(oi * short), oi);
      }
    }
  };

  // The stack and its denominator are both metal-wide, so both series are keyed by root.
  const series = (root, rows, openInterest) => {
    for (const [offset, registered, withdrawn] of rows) {
      db.prepare("INSERT INTO metal_registered_stock(root,d,registered,withdrawn) VALUES(?,?,?,?)")
        .run(root, day(offset), registered, withdrawn);
      db.prepare("INSERT OR REPLACE INTO metal_open_interest(root,d,oi) VALUES(?,?,?)")
        .run(root, day(offset), openInterest);
    }
  };

  // Silver: 35% of the stack gone in ten sessions, and the notices get left on the table.
  const silver = stub("SI");
  cohortHistory("SI", 40000);
  const drain = [1200000, 1180000, 1150000, 1120000, 1090000, 1050000, 1000000, 950000, 880000, 820000, 780000];
  series("SI", drain.map((stock, index) => [drain.length - 1 - index, stock, Math.round(stock * 0.03)]), 40000);
  // The authored dealer read is on today: 71.4% net short, twice the mild fixture history.
  for (const [category, long, short] of [["swap", 0.286, 0.714], ["m_money", 0.8, 0.2]]) {
    db.prepare(`INSERT OR REPLACE INTO cot_observation(root,report_date,category,long,short,oi,units)
      VALUES(?,?,?,?,?,?,'contracts')`)
      .run("SI", day(0), category, Math.round(40000 * long), Math.round(40000 * short), 40000);
  }
  // The first notice day opens the queue: 1,200 notices on day one, three percent of paper interest.
  db.prepare("INSERT INTO delivery_notice(ticker,d,notices,stopped) VALUES(?,?,?,?)")
    .run(silver, day(5), 1200, 300);
  for (let back = 4; back >= 1; back--) {
    db.prepare("INSERT INTO delivery_notice(ticker,d,notices,stopped) VALUES(?,?,?,?)")
      .run(silver, day(back), 12 - back * 2, 2);
  }
  save(silver, {
    kind: "registered_cover_low", day: day(0), ratio: 0.35 / 0.3,
    title: "Registered Silver cover thin",
    detail: `Silver: registered down 35.0% over 10 sessions; 780000 registered against 40000 open contracts, `
      + `report of ${day(0)} published ${day(0)}.`,
    sourceKind: "comex_registrar"
  });
  save(silver, {
    kind: "notice_queue_build", day: day(5), ratio: 0.03 / 0.02,
    title: "Delivery queue building",
    detail: `${silver}: 1200 notices against 40000 open contracts (3.0%) on the first notice day.`,
    sourceKind: "comex_notice"
  });
  save(silver, {
    kind: "dealer_net_short_extreme", day: day(0), ratio: 1.4,
    title: "Swap dealers net short extreme",
    detail: `${silver}: open interest 40000, 71.4% net share against a 51.0% three-year 90th percentile.`,
    sourceKind: "cftc_cot"
  });
  save(silver, {
    kind: "notice_unstopped", day: day(1), ratio: 10 / 12 / 0.5,
    title: "Delivery notices left unmatched",
    detail: `${silver}: 10 of 12 notices unmatched (83.3%), 2 stopped.`,
    sourceKind: "comex_notice"
  });

  // Gold: the quiet one.
  stub("GC");
  cohortHistory("GC", 380000);
  series("GC", Array.from({ length: 21 }, (_, index) => [20 - index, 2600000, 0]), 380000);

  // Copper: no notices, but a quarter of the stack was withdrawn in one session.
  const copper = stub("HG");
  cohortHistory("HG", 120000);
  series("HG", Array.from({ length: 21 }, (_, index) => [20 - index, 450000, index === 0 ? 112500 : 0]), 120000);
  save(copper, {
    kind: "registered_withdrawal_surge", day: day(0), ratio: 0.25 / 0.2,
    title: "Registered Copper withdrawn",
    detail: `Copper: 112500 withdrawn against 450000 registered (25.0%), report of ${day(0)} published ${day(0)}.`,
    sourceKind: "comex_registrar"
  });
}

function titleFor(kind, actor, issuer) {
  const a = actor?.name ?? "Market";
  switch (kind) {
    case "open_market_buy": return `${a} open-market purchase`;
    case "open_market_sell": return `${a} open-market sale`;
    case "cluster_buy": return `Cluster buying: ${a} adds`;
    case "plan_exit": return `${a} 10b5-1 plan sale`;
    case "option_exercise_hold": return `${a} exercises and holds`;
    case "new_position": return `${a} opens a new 13F position`;
    case "position_increase": return `${a} adds to 13F position`;
    case "position_exit": return `${a} exits 13F position`;
    case "committee_adjacent_buy": return `${a} buys a ${issuer.sector.toLowerCase()} name`;
    case "committee_adjacent_sell": return `${a} trims a ${issuer.sector.toLowerCase()} name`;
    case "late_disclosure": return `${a} discloses a late sale`;
    case "risk_factor_added": return "New risk factor in the 10-Q";
    case "risk_factor_removed": return "Risk factor removed";
    case "guidance_tone_shift": return "Guidance language shifted";
    case "customer_concentration": return "Customer concentration updated";
    case "segment_disclosure_shift": return "Segment disclosure changed";
    case "mdna_hedge_added": return "New hedge in MD&A";
    case "short_interest_surge": return "Short interest surged";
    case "short_interest_drop": return "Short interest fell";
    case "options_skew_bearish": return "Put skew steepened";
    case "options_skew_bullish": return "Call skew flipped positive";
    case "unusual_call_volume": return "Unusual call volume";
    default: return kind;
  }
}

export function seed(db, { now = NOW } = {}) {
  const rng = mulberry32(SEED);
  const rowsSeen = [];

  transaction(db, () => {
    for (const table of ["alerts", "watchlist", "notes", "signals", "price_points", "universe", "issuers", "actors", "meta",
      "delivery_notice", "metal_registered_stock", "metal_open_interest", "cot_observation", "registered_stock"]) {
      db.exec(`DELETE FROM ${table}`);
    }
    db.exec("DELETE FROM member_committees");
    db.exec("DELETE FROM committees");
    db.exec("DELETE FROM members");
    db.exec("DELETE FROM sqlite_sequence WHERE name IN ('signals','notes','alerts')");

    setMeta(db, "demo", "true");
    setMeta(db, "source", "demo");
    setMeta(db, "as_of", now.toISOString());
    setMeta(db, "seeded_at", now.toISOString());
    setMeta(db, "methodology_version", METHODOLOGY_VERSION);
    setMeta(db, "universe_note", "Synthetic events on real tickers. Not investment advice.");

    const actorByKey = new Map();
    const insertActor = (a) => {
      db.prepare(`INSERT INTO actors(id,name,kind,role,org,party,committee,alpha,hit_rate,sample_size,bio,
          status,chamber,state,district,bioguide_id,queue_reason)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(a.id, a.name, a.kind, a.role, a.org ?? null, a.party ?? null, a.committee ?? null, a.alpha,
          a.hit_rate ?? 0.5, a.sample_size ?? 0, a.bio, a.status ?? "resolved", a.chamber ?? null,
          a.state ?? null, a.district ?? null, a.bioguide ?? null, a.queue_reason ?? null);
      actorByKey.set(a.id, a);
    };
    for (const f of FUNDS) insertActor({ ...f, kind: "fund", hit_rate: f.hit, sample_size: f.n });
    for (const p of POLITICIANS) insertActor({ ...p, kind: "politician", hit_rate: p.hit, sample_size: p.n });

    // Demo members mirror the official shape so the member page and the derived fit work offline.
    for (const p of POLITICIANS) {
      if (!p.bioguide) continue;
      const parts = p.name.split(" ");
      db.prepare(`INSERT INTO members(bioguide_id,first_name,last_name,name,suffix,state,district,state_district,
          chamber,party,committees,updated_at)
        VALUES(?,?,?,?,NULL,?,?,?,?,?,?,?)`)
        .run(p.bioguide, parts.at(-2), parts.at(-1), p.name, p.state, p.district,
          `${p.state}${p.district}`, p.chamber, p.party, JSON.stringify(p.committees), now.toISOString());
      for (const entry of p.committees) {
        db.prepare("INSERT INTO member_committees(bioguide_id,comcode,rank,subcommittee_json,updated_at) VALUES(?,?,1,'[]',?)")
          .run(p.bioguide, entry.comcode, now.toISOString());
        db.prepare("INSERT OR IGNORE INTO committees(comcode,name,updated_at) VALUES(?,?,?)")
          .run(entry.comcode, entry.name, now.toISOString());
      }
    }

    const issuerByTicker = new Map(ISSUERS.map((i) => [i.ticker, i]));
    for (const i of ISSUERS) {
      const insiders = i.insiders.map((ins, idx) => ({
        ...ins, kind: "insider", org: i.name, alpha: 0.42 + idx * 0.13, hit_rate: 0.45 + idx * 0.1, sample_size: 11 + idx * 7,
        bio: `${ins.role} at ${i.name}; seeded disclosure history covers ${11 + idx * 7} Form 4 items.`
      }));
      for (const ins of insiders) insertActor(ins);

      db.prepare(`INSERT INTO issuers(ticker,name,sector,industry,cik,market_cap,float_shares,avg_volume,price,price_5d_ago,description,tag_json,analyst_coverage,social_heat)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(i.ticker, i.name, i.sector, i.industry, i.cik, i.cap, i.float, i.volume, i.price, i.price, i.desc, JSON.stringify(i.tags), i.coverage, i.heat);

      // Random walk backwards from today's price; drift is per-issuer storyline.
      const closes = new Array(PATH_DAYS);
      let p = i.price;
      for (let d = PATH_DAYS - 1; d >= 0; d--) {
        closes[d] = Math.max(1, p);
        const shock = (rng() - 0.5) * 2 * i.vol;
        p = Math.max(1, p / (1 + i.drift + shock));
      }
      for (let d = 0; d < PATH_DAYS; d++) {
        db.prepare("INSERT INTO price_points(ticker,d,close) VALUES(?,?,?)")
          .run(i.ticker, iso(dateAgo(PATH_DAYS - 1 - d)), round2(closes[d]));
      }
      const latest = closes[PATH_DAYS - 1];
      const fiveAgo = closes[PATH_DAYS - 6];
      db.prepare("UPDATE issuers SET price = ?, price_5d_ago = ? WHERE ticker = ?").run(round2(latest), round2(fiveAgo), i.ticker);
      i._closes = closes;
      i._price = round2(latest);
    }

    for (const ins of ISSUERS.flatMap((i) => i.insiders)) {
      if (!actorByKey.has(ins.id)) throw new Error(`missing actor ${ins.id}`);
    }

    let n = 0;
    for (const story of stories()) {
      const issuer = issuerByTicker.get(story.ticker);
      if (!issuer) throw new Error(`unknown ticker ${story.ticker}`);
      for (const entry of story.signals) {
        const actor = entry.actor ? actorByKey.get(entry.actor) : null;
        if (entry.actor && !actor) throw new Error(`unknown actor ${entry.actor}`);
        const meta = KINDS[entry.kind];
        if (!meta) throw new Error(`unknown kind ${entry.kind}`);
        const source = sourceFor(entry.kind, actor);
        const observed = dateAgo(entry.daysAgo);
        const informed = dateAgo(entry.daysAgo + entry.lag);
        const idx = Math.max(0, PATH_DAYS - 1 - entry.daysAgo);
        const acc = `000${issuer.cik.replace(/^0+/, "")}-26-000${String(100 + n).padStart(3, "0")}`;
        const ref = SOURCES[source].ref.replace("{acc}", acc).replace("{obs}", iso(observed));
        const url = sourceUrl(source, issuer, actor);
        const house = source === "house";
        const positioning = meta.lens === "positioning";
        const financial = source === "finra";
        const publication = iso(observed);
        const settlement = iso(informed);
        const accession = entry.accession ?? (house ? `2003${String(100 + n).padStart(4, "0")}` : null);
        const signal = {
          external_id: `demo-${issuer.ticker}-${n}`,
          ticker: issuer.ticker,
          actor_id: actor?.id ?? null,
          lens: meta.lens,
          kind: entry.kind,
          direction: entry.dir,
          title: entry.title ?? titleFor(entry.kind, actor, issuer),
          detail: entry.detail,
          strength: entry.strength,
          informed_at: iso(informed),
          observed_at: iso(observed),
          source_kind: SOURCES[source].kind,
          source_ref: ref,
          source_url: url,
          source_id: sourceIdFor(source),
          eligibility_rule: positioning ? "corroborated_or_high" : house ? "committee_fit" : null,
          expected_move: positioning ? 0.07 : house ? 0.04 : null,
          lag_kind: positioning ? (financial ? "periodic" : "snapshot") : house ? "disclosure" : null,
          strength_model: positioning ? "ratio_tiers" : house ? "band_midpoint" : null,
          band_cap: house ? 4 : null,
          band_unknown: house ? 3 : null,
          band_tiers: house ? JSON.stringify(HOUSE_BAND_TIERS) : null,
          ratio_tiers: positioning ? JSON.stringify(financial ? FINRA_RATIO_TIERS : RATIO_TIERS) : null,
          relationship_discount: house ? 0.8 : null,
          half_life_days: positioning ? (financial ? 10 : 8) : house ? 14 : null,
          relationship: house ? entry.relationship ?? "self" : null,
          amount_low: entry.amount_low ?? null,
          amount_high: entry.amount_high ?? null,
          publication_date: positioning ? publication : "",
          settlement_date: positioning ? settlement : null,
          ratio: positioning ? entry.ratio ?? 1 : null,
          days_to_cover: positioning && financial ? entry.days_to_cover ?? null : null,
          days_to_cover_state: positioning
            ? (!financial ? "unavailable"
              : entry.days_to_cover === 999.99 ? "sentinel" : "reported")
            : null,
          accession,
          committee_fit: house ? entry.fit ?? 1 : 0,
          document_type: house ? "PTR" : null,
          excerpt: entry.excerpt,
          provenance_quality: SOURCES[source].q,
          crowding: entry.crowd,
          price_at_disclosure: issuer._closes[idx],
          cluster_key: entry.cluster ?? null,
          status: entry.status ?? "open",
          source: "demo",
          as_of: now.toISOString()
        };
        validate(signal);
        try {
        db.prepare(`INSERT INTO signals(external_id,ticker,actor_id,lens,kind,direction,title,detail,strength,informed_at,observed_at,
            source_kind,source_ref,source_url,excerpt,provenance_quality,crowding,price_at_disclosure,cluster_key,status,source,as_of,
            source_id,eligibility_rule,expected_move,lag_kind,strength_model,band_cap,band_unknown,band_tiers_json,
            relationship_discount,half_life_days,relationship,amount_low,amount_high,
            publication_date,settlement_date,ratio,days_to_cover,days_to_cover_state,ratio_tiers_json,
            accession,committee_fit,document_type)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          signal.external_id, signal.ticker, signal.actor_id, signal.lens, signal.kind, signal.direction, signal.title,
          signal.detail, signal.strength, signal.informed_at, signal.observed_at, signal.source_kind, signal.source_ref,
          signal.source_url, signal.excerpt, signal.provenance_quality, signal.crowding, signal.price_at_disclosure,
          signal.cluster_key, signal.status, signal.source, signal.as_of, signal.source_id, signal.eligibility_rule,
          signal.expected_move, signal.lag_kind, signal.strength_model, signal.band_cap, signal.band_unknown,
          signal.band_tiers, signal.relationship_discount, signal.half_life_days, signal.relationship,
          signal.amount_low, signal.amount_high, signal.publication_date, signal.settlement_date,
          signal.ratio, signal.days_to_cover, signal.days_to_cover_state, signal.ratio_tiers,
          signal.accession, signal.committee_fit, signal.document_type
        );
        } catch (err) {
          console.error("insert failed", signal.external_id, signal.ticker, signal.actor_id,
            db.prepare("SELECT COUNT(*) n FROM issuers WHERE ticker=?").get(signal.ticker).n,
            signal.actor_id ? db.prepare("SELECT COUNT(*) n FROM actors WHERE id=?").get(signal.actor_id).n : "no-actor");
          throw err;
        }
        rowsSeen.push(signal);
        n++;
      }
    }

    seedFutures(db, now);

    const nowIso = now.toISOString();
    for (const ticker of WATCH) {
      db.prepare("INSERT INTO watchlist(ticker,note,created_at) VALUES(?,?,?)")
        .run(ticker, ticker === "VST" ? "data-center PPA evidence" : ticker === "WAL" ? "CRE maturity wall" : "AI capex read", nowIso);
    }
    db.prepare("INSERT INTO notes(ticker,author,body,source_url,confidence,created_at) VALUES(?,?,?,?,?,?)")
      .run("VST", "lead", "ERCOT interconnection queue shows two new 500MW requests near the PPA sites. Confirm counterparties before sizing.", "https://www.ercot.com/gridinfo/resource", 0.7, nowIso);
    db.prepare("INSERT INTO notes(ticker,author,body,source_url,confidence,created_at) VALUES(?,?,?,?,?,?)")
      .run("WAL", "lead", "Office CRE is 31% of the book; ask whether the new sub-limit is disclosure-driven or a covenant change.", null, 0.6, new Date(now.getTime() - 2 * DAY).toISOString());

    const recent = db.prepare("SELECT s.*, i.name FROM signals s JOIN issuers i ON i.ticker = s.ticker WHERE s.ticker IN ('NVDA','VST','WAL') AND s.observed_at >= ? AND s.strength >= 4 ORDER BY s.observed_at DESC").all(iso(dateAgo(7)));
    for (const s of recent) {
      db.prepare("INSERT INTO alerts(ticker,signal_id,level,title,body,created_at) VALUES(?,?,?,?,?,?)")
        .run(s.ticker, s.id, s.strength === 5 ? "critical" : "high", `${s.ticker}: ${s.title}`, s.detail, nowIso);
    }

    setMeta(db, "signal_count", String(rowsSeen.length));
    setMeta(db, "issuer_count", String(ISSUERS.length));
  });

  return rowsSeen.length;
}

const round2 = (n) => Math.round(n * 100) / 100;

export function validate(signal) {
  const fail = (m) => { throw new Error(`${signal.external_id}: ${m}`); };
  if (!KINDS[signal.kind]) fail("unknown kind");
  if (KINDS[signal.kind].lens !== signal.lens) fail("lens mismatch");
  if (!["bullish", "bearish", "neutral"].includes(signal.direction)) fail("bad direction");
  if (!Number.isInteger(signal.strength) || signal.strength < 1 || signal.strength > 5) fail("bad strength");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(signal.informed_at) || !/^\d{4}-\d{2}-\d{2}$/.test(signal.observed_at)) fail("bad date");
  if (Date.parse(signal.observed_at) < Date.parse(signal.informed_at)) fail("observed before informed");
  if (signal.provenance_quality < 0 || signal.provenance_quality > 1) fail("bad provenance");
  if (signal.crowding < 0 || signal.crowding > 1) fail("bad crowding");
  if (!signal.source_url.startsWith("https://")) fail("insecure source");
  if (!signal.detail || !signal.excerpt) fail("missing copy");
  return true;
}

export function run({ dbPath = process.env.FAROUT_DB || DEMO_DB_PATH } = {}) {
  const db = openDb(dbPath);
  const before = getMeta(db, "seeded_at");
  const count = seed(db);
  const issuers = db.prepare("SELECT COUNT(*) AS n FROM issuers").get().n;
  db.close();
  return { count, issuers, reseeded: Boolean(before), dbPath };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = run();
  console.log(`Seeded ${out.count} signals across ${out.issuers} issuers into ${out.dbPath}`);
  console.log("Demo data only. Run: pnpm start");
}

// Offline House PTR fixture cases. Each case is a recorded or synthesized Clerk-layout report with
// its own price bar, so the parser states and every eligibility branch (fit, non-fit, ambiguous,
// late, encrypted, scan, high band) run without a network. The page builder reproduces the printed
// column geometry the parser keys on; DocIDs, filers and issuers are realistic but stable.
//
// A case is data, not a test: `test/house-fixtures.test.js` drives every field.

import { readFileSync } from "node:fs";

export const FIXTURE = (name) => readFileSync(new URL(`./${name}`, import.meta.url));

export const AMBIGUOUS_MEMBER_DATA = readFileSync(new URL("./MemberData-ambiguous.xml", import.meta.url), "utf8");

// The printed header's own starts. The parser derives every column band from these.
const HEADER = [
  [25, "ID"], [65, "Owner"], [104, "Asset"], [262, "Transaction"], [326, "Date"],
  [381, "Notification"], [446, "Amount"], [524, "Cap."]
];

/** A Clerk-shaped page from one case row. Amounts that wrap are printed as two items, as on paper. */
export function pagesFor(item) {
  const items = [
    { x: 21, y: 600, text: "Name:" },
    { x: 99, y: 600, text: `Hon. ${item.filer.first} ${item.filer.last}` },
    { x: 21, y: 580, text: "State/District:" },
    { x: 99, y: 580, text: item.filer.state_district },
    ...HEADER.map(([x, text]) => ({ x, y: 503, text })),
    { x: 65, y: 459, text: item.owner ?? "" },
    { x: 104, y: 459, text: item.asset },
    { x: 262, y: 459, text: item.type ?? "P" },
    { x: 326, y: 459, text: item.trade_date },
    { x: 381, y: 459, text: item.notification_date ?? item.trade_date },
    { x: 446, y: 459, text: item.amount.split(" - ")[0] + (item.amount.includes(" - ") ? " -" : "") }
  ];
  if (item.amount.includes(" - ")) {
    items.push({ x: 446, y: 448, text: `$${item.amount.split(" - ")[1].replace(/^\$/, "")}` });
  }
  items.push(
    { x: 104, y: 431, text: `F      S     : ${item.filings ?? "New"}` },
    { x: 104, y: 418, text: "S         O : Brokerage account" },
    { x: 104, y: 405, text: `D          : ${item.description ?? "Open market."}` }
  );
  return [{ items }];
}

const caseOf = (over) => ({
  filings: "New",
  owner: "",
  ...over,
  pages: over.pages ?? (() => pagesFor(over))
});

/** High band with committee fit: tier 4 capped, plus the fit tier, at the ceiling. */
export const HIGH_BAND = caseOf({
  id: "high-band", state: "GA", docId: "20040001", filing_date: "2026-12-10",
  filer: { first: "Richard W.", last: "Allen", state_district: "GA12" },
  member: { bioguide_id: "A000372", name: "Richard W. Allen", state: "GA", district: "12" },
  sector: "Consumer Staples", ticker: "ADM", watch: true,
  asset: "Archer-Daniels-Midland Co (ADM) [ST]", owner: "DC",
  trade_date: "11/20/2026", amount: "$500,001 - $1,000,000",
  price_bar: { ticker: "ADM", day: "2026-11-20", close: 63.40 },
  expected: { outcome: "parsed", fit: 1, strength: 5, relationship: "dependent", late: 0, rows: 1 }
});

/** The same printed name as two official rows: an ambiguity, queued before any AIX weight. */
export const AMBIGUOUS = caseOf({
  id: "ambiguous", state: "AR", docId: "20040002", filing_date: "2026-12-10",
  filer: { first: "James French", last: "Hill", state_district: "AR02" },
  member: null, memberData: AMBIGUOUS_MEMBER_DATA,
  sector: "Real Estate", ticker: "VNO", watch: true,
  asset: "Vornado Realty Trust (VNO) [ST]", owner: "SP",
  trade_date: "11/18/2026", amount: "$150,001 - $500,000",
  price_bar: { ticker: "VNO", day: "2026-11-18", close: 31.20 },
  expected: { outcome: "parsed", fit: 0, strength: 3, identity: "ambiguous", late: 0, rows: 1 }
});

/** A trade beyond 45 days before filing: its own late signal and the ordinary sibling. */
export const LATE = caseOf({
  id: "late", state: "TN", docId: "20040003", filing_date: "2026-12-10",
  filer: { first: "Diana", last: "Harshbarger", state_district: "TN01" },
  member: { bioguide_id: "H001086", name: "Diana Harshbarger", state: "TN", district: "01" },
  sector: "Biotechnology", ticker: "SRPT", watch: true,
  asset: "Sarepta Therapeutics Inc (SRPT) [ST]", owner: "SP",
  trade_date: "10/01/2026", amount: "$150,001 - $500,000",
  price_bar: { ticker: "SRPT", day: "2026-10-01", close: 118.40 },
  expected: { outcome: "parsed", fit: 1, strength: 4, late: 1, rows: 2 }
});

/** A priced, high-band trade on a sector the member's committee cannot touch. */
export const NON_FIT = caseOf({
  id: "non-fit", state: "MA", docId: "20040004", filing_date: "2026-12-10",
  filer: { first: "Jake", last: "Auchincloss", state_district: "MA04" },
  member: { bioguide_id: "A000148", name: "Jake Auchincloss", state: "MA", district: "04" },
  sector: "Machinery", ticker: "CAT", watch: true,
  asset: "Caterpillar Inc (CAT) [ST]", owner: "",
  trade_date: "11/24/2026", amount: "$500,001 - $1,000,000",
  price_bar: { ticker: "CAT", day: "2026-11-24", close: 412.60 },
  expected: { outcome: "parsed", fit: 0, strength: 4, nonFit: true, late: 0, rows: 1 }
});

/** A recorded electronic original (AR) and its real band, through the real PDF extractor. */
export const NORMAL = {
  id: "normal", state: "AR", docId: "20035807", filing_date: "2026-12-10",
  filer: { first: "James French", last: "Hill", state_district: "AR02" },
  member: { bioguide_id: "H001072", name: "James French Hill", state: "AR", district: "02" },
  sector: "Real Estate", ticker: "JBGS", watch: true,
  bytes: FIXTURE("ptr-normal.pdf"),
  price_bar: { ticker: "JBGS", day: "2026-11-09", close: 26.40 },
  expected: { outcome: "parsed", fit: 1, strength: 2, relationship: "self", late: 0, rows: 1 }
};

/** A password-protected electronic form: typed rejection, no invented rows. */
export const ENCRYPTED = {
  id: "encrypted", state: "AR", docId: "20040005", filing_date: "2026-12-10",
  filer: { first: "James French", last: "Hill", state_district: "AR02" },
  member: { bioguide_id: "H001072", name: "James French Hill", state: "AR", district: "02" },
  bytes: FIXTURE("ptr-encrypted.pdf"),
  expected: { outcome: "rejected", rejection: "encrypted_pdf", rows: 0 }
};

/** A scan with no text layer: needs_ocr, visible in the inbox. */
export const SCAN = {
  id: "scan", state: "TN", docId: "9116257", filing_date: "2026-12-10",
  filer: { first: "Diana", last: "Harshbarger", state_district: "TN01" },
  member: { bioguide_id: "H001086", name: "Diana Harshbarger", state: "TN", district: "01" },
  bytes: FIXTURE("ptr-scan.pdf"),
  expected: { outcome: "needs_ocr", rejection: "needs_ocr", rows: 0 }
};

/** One more state each, so the fixture set spans ten states and a second fit sector. */
export const CA_BEVERAGE = caseOf({
  id: "ca-beverage", state: "CA", docId: "20040010", filing_date: "2026-12-10",
  filer: { first: "Nancy", last: "Pelosi", state_district: "CA11" },
  member: { bioguide_id: "P000197", name: "Nancy Pelosi", state: "CA", district: "11" },
  sector: "Beverages", ticker: "KO", watch: true,
  asset: "Coca-Cola Co (KO) [ST]", owner: "",
  trade_date: "11/19/2026", amount: "$150,001 - $500,000",
  price_bar: { ticker: "KO", day: "2026-11-19", close: 61.20 },
  expected: { outcome: "parsed", fit: 0, strength: 3, nonFit: true, late: 0, rows: 1 }
});

export const OK_ENERGY = caseOf({
  id: "ok-energy", state: "OK", docId: "20040011", filing_date: "2026-12-10",
  filer: { first: "Tom", last: "Cole", state_district: "OK04" },
  member: { bioguide_id: "C001053", name: "Tom Cole", state: "OK", district: "04" },
  sector: "Energy", ticker: "XOM", watch: false,
  asset: "Exxon Mobil Corp (XOM) [ST]", owner: "",
  trade_date: "11/17/2026", amount: "$1,001 - $15,000",
  price_bar: { ticker: "XOM", day: "2026-11-17", close: 108.10 },
  expected: { outcome: "parsed", fit: 0, strength: 1, nonFit: true, late: 0, rows: 1 }
});

export const AQ_STAPLES = caseOf({
  id: "aq-staples", state: "AQ", docId: "20040012", filing_date: "2026-12-10",
  filer: { first: "Aumua Amata", last: "Radewagen", state_district: "AQ00" },
  member: { bioguide_id: "R000600", name: "Aumua Amata Radewagen", state: "AQ", district: "00" },
  sector: "Consumer Staples", ticker: "PG", watch: false,
  asset: "Procter & Gamble Co (PG) [ST]", owner: "SP",
  trade_date: "11/18/2026", amount: "$150,001 - $500,000",
  price_bar: { ticker: "PG", day: "2026-11-18", close: 152.30 },
  expected: { outcome: "parsed", fit: 0, strength: 3, nonFit: true, late: 0, rows: 1 }
});

export const IN_MATERIALS = caseOf({
  id: "in-materials", state: "IN", docId: "20040013", filing_date: "2026-12-10",
  filer: { first: "Mary Theresa", last: "Allen", state_district: "IN08" },
  member: { bioguide_id: "A000380", name: "Mary Theresa Allen", state: "IN", district: "08" },
  sector: "Materials", ticker: "MOS", watch: true,
  asset: "Mosaic Co (MOS) [ST]", owner: "",
  trade_date: "11/20/2026", amount: "$150,001 - $500,000",
  price_bar: { ticker: "MOS", day: "2026-11-20", close: 29.40 },
  expected: { outcome: "parsed", fit: 1, strength: 4, late: 0, rows: 1 }
});

export const NC_MATERIALS = caseOf({
  id: "nc-materials", state: "NC", docId: "20040014", filing_date: "2026-12-10",
  filer: { first: "David", last: "Rouzer", state_district: "NC07" },
  member: { bioguide_id: "R000603", name: "David Rouzer", state: "NC", district: "07" },
  sector: "Materials", ticker: "DE", watch: true,
  asset: "Deere & Co (DE) [ST]", owner: "",
  trade_date: "11/16/2026", amount: "$500,001 - $1,000,000",
  price_bar: { ticker: "DE", day: "2026-11-16", close: 402.10 },
  expected: { outcome: "parsed", fit: 1, strength: 5, late: 0, rows: 1 }
});

export const NY_FINANCIALS = caseOf({
  id: "ny-financials", state: "NY", docId: "20040015", filing_date: "2026-12-10",
  filer: { first: "Grace", last: "Meng", state_district: "NY06" },
  member: { bioguide_id: "M001188", name: "Grace Meng", state: "NY", district: "06" },
  sector: "Financials", ticker: "JPM", watch: true,
  asset: "JPMorgan Chase & Co (JPM) [ST]", owner: "",
  trade_date: "11/21/2026", amount: "$150,001 - $500,000",
  price_bar: { ticker: "JPM", day: "2026-11-21", close: 244.80 },
  expected: { outcome: "parsed", fit: 1, strength: 4, late: 0, rows: 1 }
});

export const CASES = Object.freeze([
  HIGH_BAND, AMBIGUOUS, LATE, NON_FIT, NORMAL, ENCRYPTED, SCAN,
  CA_BEVERAGE, OK_ENERGY, AQ_STAPLES, IN_MATERIALS, NC_MATERIALS, NY_FINANCIALS
]);

/** One case per state the fixture set covers. */
export const STATES = Object.freeze([...new Set(CASES.map((item) => item.state))].sort());


import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseForm4 } from "../src/form4.js";

const fixture = (name) => readFileSync(new URL(`./fixtures/form4/${name}`, import.meta.url), "utf8");

const ACCESSIONS = {
  planSale: {
    accession: "0001836988-26-000033",
    issuerCik: "0001555279",
    acceptanceAt: "2026-12-04T21:30:00.000Z",
    sourceUrl: "https://www.sec.gov/Archives/edgar/data/1555279/000183698826000033/form4-12042026_041208.xml",
    rawPath: "data/raw/0001836988-26-000033.xml"
  }
};

function context(overrides = {}) {
  return {
    accession: "0001555279-26-000001",
    issuerCik: "0001555279",
    ticker: "FIX",
    acceptanceAt: "2026-12-04T21:30:00.000Z",
    sourceUrl: "https://www.sec.gov/Archives/edgar/data/1555279/000155527926000001/form4.xml",
    rawPath: "data/raw/0001555279-26-000001.xml",
    ...overrides
  };
}

test("an absent document rejects as absent_xml", () => {
  const result = parseForm4(null, context());
  assert.equal(result.ok, false);
  assert.equal(result.rejection.code, "absent_xml");
  assert.match(result.rejection.message, /no raw XML/);
});

test("a truncated document rejects as malformed_xml", () => {
  const result = parseForm4(fixture("malformed.xml"), context());
  assert.equal(result.ok, false);
  assert.equal(result.rejection.code, "malformed_xml");
  assert.match(result.rejection.message, /parsed/);
});

const owner = (cik = "0001837002", seq = 1) => `<reportingOwner><reportingOwnerId><rptOwnerCik>${cik}</rptOwnerCik>
  <rptOwnerName>Owner ${seq}</rptOwnerName></reportingOwnerId>
  <reportingOwnerRelationship><isDirector>true</isDirector></reportingOwnerRelationship></reportingOwner>`;

const row = ({ code = "P", security = true, date = true, shares = true, price = true, post = true, nature = true } = {}) => `
  <nonDerivativeTransaction>
    ${security ? "<securityTitle><value>Common Stock</value></securityTitle>" : ""}
    ${date ? '<transactionDate><value>2026-12-02</value></transactionDate>' : ""}
    ${code == null ? "" : `<transactionCoding><transactionCode>${code}</transactionCode></transactionCoding>`}
    <transactionAmounts>
      ${shares ? "<transactionShares><value>500</value></transactionShares>" : ""}
      ${price ? "<transactionPricePerShare><value>9.5</value></transactionPricePerShare>" : ""}
      <transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode>
    </transactionAmounts>
    ${post ? "<postTransactionAmounts><sharesOwnedFollowingTransaction><value>1000</value></sharesOwnedFollowingTransaction></postTransactionAmounts>" : ""}
    ${nature ? "<ownershipNature><directOrIndirectOwnership><value>D</value></directOrIndirectOwnership></ownershipNature>" : ""}
  </nonDerivativeTransaction>`;

function document({ documentType = "4", owners = [owner()], rows = [row()], table = true, issuer = true } = {}) {
  return `<ownershipDocument><schemaVersion>X0609</schemaVersion>
    <documentType>${documentType}</documentType><periodOfReport>2026-12-02</periodOfReport>
    ${issuer ? "<issuer><issuerCik>0001555279</issuerCik><issuerName>Struct Co</issuerName><issuerTradingSymbol>STR</issuerTradingSymbol></issuer>" : ""}
    ${owners.join("")}
    <aff10b5One>0</aff10b5One>
    ${table ? `<nonDerivativeTable>${rows.join("")}</nonDerivativeTable>` : ""}
  </ownershipDocument>`;
}

test("a document without a non-derivative table rejects structurally", () => {
  const result = parseForm4(document({ table: false }), context());
  assert.equal(result.ok, false);
  assert.equal(result.rejection.code, "missing_non_derivative_table");
});

test("more than ten reporting owners rejects structurally", () => {
  const owners = Array.from({ length: 11 }, (_, index) => owner(String(1000 + index).padStart(10, "0"), index));
  const result = parseForm4(document({ owners }), context());
  assert.equal(result.ok, false);
  assert.equal(result.rejection.code, "too_many_owners");
});

test("a missing issuer CIK rejects when the context has none either", () => {
  const result = parseForm4(document({ issuer: false }), context({ issuerCik: "" }));
  assert.equal(result.ok, false);
  assert.equal(result.rejection.code, "missing_issuer");
});

test("elements out of the v5.4 sequence reject", () => {
  const issuer = "<issuer><issuerCik>0001555279</issuerCik><issuerName>Struct Co</issuerName><issuerTradingSymbol>STR</issuerTradingSymbol></issuer>";
  const xml = `<ownershipDocument><documentType>4</documentType><periodOfReport>2026-12-02</periodOfReport>
    <aff10b5One>0</aff10b5One><nonDerivativeTable>${row()}</nonDerivativeTable>${issuer}${owner()}
  </ownershipDocument>`;
  const result = parseForm4(xml, context());
  assert.equal(result.ok, false);
  assert.equal(result.rejection.code, "misordered_document");
});

for (const [label, field] of [
  ["security title", { security: false }],
  ["transaction date", { date: false }],
  ["transaction code", { code: null }],
  ["share count", { shares: false }],
  ["post-transaction holding", { post: false }],
  ["ownership nature", { nature: false }]
]) {
  test(`a transaction row without its ${label} rejects as malformed`, () => {
    const result = parseForm4(document({ rows: [row(field)] }), context());
    assert.equal(result.ok, false);
    assert.equal(result.rejection.code, "malformed_row");
    assert.match(result.rejection.message, /Row 0/);
  });
}

test("a non-Form 4 root rejects as not_form4", () => {
  const result = parseForm4("<ownershipDocument><documentType>3</documentType></ownershipDocument>", context());
  assert.equal(result.ok, false);
  assert.equal(result.rejection.code, "not_form4");
});

test("a document with only unknown non-derivative codes rejects and names the code", () => {
  const result = parseForm4(fixture("unknown-code.xml"), context());
  assert.equal(result.ok, false);
  assert.equal(result.rejection.code, "unknown_code");
  assert.match(result.rejection.message, /"Q"/);
});

test("an unknown code beside a purchase still parses and warns", () => {
  const result = parseForm4(fixture("mixed-unknown.xml"), context());
  assert.equal(result.ok, true);
  assert.equal(result.signals.length, 1);
  assert.equal(result.signals[0].kind, "open_market_buy");
  assert.equal(result.warnings.length, 1);
  assert.equal(result.warnings[0].row_index, 1);
});

test("grants and withholding rows reject as no_supported_rows", () => {
  const result = parseForm4(fixture("no-supported-rows.xml"), context());
  assert.equal(result.ok, false);
  assert.equal(result.rejection.code, "no_supported_rows");
  const empty = parseForm4(fixture("holding-only.xml"), context());
  assert.equal(empty.rejection.code, "no_supported_rows");
});

test("a pre-2023 document without aff10b5One or timeliness parses as an ordinary purchase", () => {
  const result = parseForm4(fixture("pre-2023-no-flags.xml"), context({
    accession: "0000320193-22-000001",
    acceptanceAt: "2022-03-16T21:00:00.000Z"
  }));
  assert.equal(result.ok, true);
  assert.equal(result.signals.length, 1);
  const [signal] = result.signals;
  assert.equal(signal.kind, "open_market_buy");
  assert.equal(signal.plan_flag, 0);
  assert.equal(signal.timeliness, null);
  assert.equal(signal.actor_id, "owner:0001214156");
  assert.equal(signal.price_at_disclosure, 150.4);
});

test("a recorded open-market purchase parses as a bullish buy on every row", () => {
  const result = parseForm4(fixture("purchase-eltk.xml"), context({ accession: "0001178913-26-005301" }));
  assert.equal(result.ok, true);
  assert.equal(result.signals.length, 29);
  assert.equal(result.signals[0].kind, "open_market_buy");
  assert.equal(result.signals[0].direction, "bullish");
  assert.equal(result.signals[0].row_index, 0);
  assert.equal(result.signals[0].ticker, "ELTK");
  assert.equal(result.signals[28].row_index, 28);
  assert.equal(result.signals[0].plan_flag, 1);
});

test("a recorded open-market sale without a plan flag is an ordinary sale", () => {
  const result = parseForm4(fixture("sale-cvco.xml"), context({ accession: "0001628280-26-071170" }));
  assert.equal(result.ok, true);
  assert.equal(result.signals.length, 1);
  assert.equal(result.signals[0].kind, "open_market_sell");
  assert.equal(result.signals[0].direction, "bearish");
  assert.equal(result.signals[0].plan_flag, 0);
  assert.equal(result.signals[0].ticker, "CVCO");
});

test("an exercise plus sales yields only the sale rows, never the exercise", () => {
  const xml = fixture("exercise-sale-htfl.xml");
  const rows = [...xml.matchAll(/<nonDerivativeTransaction>[\s\S]*?<\/nonDerivativeTransaction>/g)]
    .map((match, index) => ({ index, code: match[0].match(/<transactionCode>([A-Z])</)?.[1] }));
  const expected = rows.filter((row) => row.code === "S").map((row) => row.index);
  assert.ok(rows.some((row) => row.code === "M"), "the filing carries an exercise");
  assert.ok(expected.length > 1);

  const result = parseForm4(xml, context({ accession: "0001464521-26-000175" }));
  assert.equal(result.ok, true);
  assert.equal(result.signals.length, expected.length);
  assert.ok(result.signals.every((s) => s.table === "non_derivative"));
  assert.ok(result.signals.every((s) => s.kind === "plan_exit"));
  assert.deepEqual(result.signals.map((s) => s.row_index), expected);
});

test("a joint filing keeps every owner and leads with the first", () => {
  const result = parseForm4(fixture("joint-amal.xml"), context({
    accession: "0000902664-26-004395",
    issuerCik: "0001823608"
  }));
  assert.equal(result.ok, true);
  assert.equal(result.signals.length, 1);
  assert.equal(result.filing.owners.length, 10);
  const [signal] = result.signals;
  assert.equal(signal.actor_id, "owner:0002008869");
  const coOwners = JSON.parse(signal.co_owner_json);
  assert.equal(coOwners.length, 9);
  assert.equal(coOwners[0].name, "Chicago & Midwest Regional Joint Board, Workers United");
  assert.equal(signal.ticker, "AMAL");
  assert.equal(signal.kind, "open_market_sell");
  assert.equal(signal.plan_flag, 0);
});

test("an empty timeliness and a false 10b5-1 flag stay unplanned", () => {
  const result = parseForm4(fixture("joint-amal.xml"), context({ accession: "0000902664-26-004395", issuerCik: "0001823608" }));
  assert.equal(result.signals[0].plan_flag, 0);
});

test("a filing whose issuer symbol is N/A falls back to the context ticker", () => {
  const xml = fixture("joint-pershing.xml");
  const withoutContext = parseForm4(xml, context({ accession: "0001140361-26-042135", issuerCik: "0001895582", ticker: "" }));
  assert.equal(withoutContext.ok, false);
  assert.equal(withoutContext.rejection.code, "missing_symbol");
});

test("a full submission .txt with an SGML header is accepted via its XML block", () => {
  const xml = fixture("sale-cvco.xml");
  const wrapped = `<SEC-DOCUMENT>0001628280-26-071170.txt : 20261209\n<SEC-HEADER>CONFORMED SUBMISSION TYPE: 4</SEC-HEADER>\n<DOCUMENT>\n<TYPE>4\n<XML>\n${xml}\n</XML>\n</DOCUMENT>\n</SEC-DOCUMENT>`;
  const result = parseForm4(wrapped, context({ accession: "0001628280-26-071170" }));
  assert.equal(result.ok, true);
  assert.equal(result.signals[0].ticker, "CVCO");
});

test("a filing accepted more than two business days after the trade is late without a flag", () => {
  const result = parseForm4(fixture("sale-cvco.xml"), context({
    accession: "0001628280-26-071170",
    acceptanceAt: "2026-12-31T21:00:00.000Z"
  }));
  assert.equal(result.ok, true);
  assert.equal(result.signals[0].timeliness, "L");
  assert.match(result.signals[0].detail, /Filed late\./);
});

test("a filing accepted within two business days is on time", () => {
  const result = parseForm4(fixture("sale-cvco.xml"), context({
    accession: "0001628280-26-071170",
    acceptanceAt: "2026-11-06T21:00:00.000Z"
  }));
  assert.equal(result.signals[0].timeliness, null);
  assert.doesNotMatch(result.signals[0].detail, /Filed late/);
});

test("an explicit transactionTimeliness L flags lateness even on a prompt acceptance", () => {
  const result = parseForm4(fixture("late-flag-explicit.xml"), context({
    accession: "0001628280-26-071170",
    acceptanceAt: "2026-11-06T21:00:00.000Z"
  }));
  assert.equal(result.ok, true);
  assert.equal(result.signals[0].timeliness, "L");
  assert.match(result.signals[0].detail, /Filed late\./);
});

test("a recorded late filing is flagged from its accepted date and kept", () => {
  const result = parseForm4(fixture("late-note-0001193125-25-220851.xml"), context({
    accession: "0001193125-25-220851",
    issuerCik: "0001823466",
    acceptanceAt: "2025-09-26T20:00:00.000Z"
  }));
  assert.equal(result.ok, true);
  assert.equal(result.signals.length, 1);
  assert.equal(result.signals[0].kind, "plan_exit");
  assert.equal(result.signals[0].plan_flag, 1);
  assert.equal(result.signals[0].timeliness, "L");
  assert.match(result.signals[0].detail, /Filed late\./);
  assert.equal(result.signals[0].informed_at, "2025-01-06");
  assert.equal(result.signals[0].observed_at, "2025-09-26T20:00:00.000Z");
});

test("a recorded 10b5-1 sale parses to one plan-exit signal with provenance", () => {
  const result = parseForm4(fixture("plan-sale-908devices-0001836988-26-000033.xml"), ACCESSIONS.planSale);
  assert.equal(result.ok, true);
  assert.equal(result.signals.length, 1);
  const [signal] = result.signals;
  assert.equal(signal.kind, "plan_exit");
  assert.equal(signal.direction, "bearish");
  assert.equal(signal.lens, "insiders");
  assert.equal(signal.row_key, "0001836988-26-000033|non_derivative|0");
  assert.equal(signal.accession, "0001836988-26-000033");
  assert.equal(signal.table, "non_derivative");
  assert.equal(signal.row_index, 0);
  assert.equal(signal.document_type, "4");
  assert.equal(signal.plan_flag, 1);
  assert.equal(signal.timeliness, null);
  assert.equal(signal.ticker, "MASS");
  assert.equal(signal.actor_id, "owner:0001836988");
  assert.equal(signal.informed_at, "2026-12-02");
  assert.equal(signal.observed_at, "2026-12-04T21:30:00.000Z");
  assert.equal(signal.price_at_disclosure, 10.15);
  assert.match(signal.source_url, /^https:\/\/www\.sec\.gov\/Archives\//);
  assert.equal(signal.raw_path, "data/raw/0001836988-26-000033.xml");
  assert.equal(signal.co_owner_json, "[]");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openDb } from "../src/db.js";
import { storeFiling, listFilings, filingCounts } from "../src/filings.js";

const fixture = (name) => readFileSync(new URL(`./fixtures/form4/${name}`, import.meta.url), "utf8");

const PLAN_SALE = {
  accession: "0001836988-26-000033",
  cik: "0001555279",
  ticker: "MASS",
  formType: "4",
  filedAt: "2026-12-04T21:30:00.000Z",
  fetchedAt: "2026-12-10T18:00:00.000Z",
  rawXml: fixture("plan-sale-908devices-0001836988-26-000033.xml"),
  rawPath: "data/raw/0001836988-26-000033.xml",
  sourceUrl: "https://www.sec.gov/Archives/edgar/data/1555279/000183698826000033/form4-12042026_041208.xml"
};

function liveDb() {
  return openDb(":memory:", { mode: "live" });
}

test("a store copies every descriptor scoring field through sourceFields", async () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    const { getSource } = await import("../src/sources/index.js");
    const source = getSource("sec-form4").descriptor;
    storeFiling(db, { ...PLAN_SALE }, { source });
    const signal = db.prepare("SELECT * FROM signals").get();
    assert.equal(signal.strength_model, "value_role");
    assert.equal(signal.half_life_days, source.half_life);
    assert.equal(signal.relationship_discount, 1);
    assert.equal(signal.band_cap, null);
    assert.equal(signal.source_id, "sec-form4");
  } finally {
    db.close();
  }
});

test("a fetched filing lands in the inbox as parsed with its signal and provenance", () => {
  const db = liveDb();
  try {
    const outcome = storeFiling(db, PLAN_SALE);
    assert.equal(outcome.state, "parsed");
    assert.deepEqual(outcome.row_keys, ["0001836988-26-000033|non_derivative|0"]);

    const signals = db.prepare("SELECT * FROM signals").all();
    assert.equal(signals.length, 1);
    assert.equal(signals[0].kind, "plan_exit");
    assert.equal(signals[0].ticker, "MASS");
    assert.equal(signals[0].source, "live");
    assert.equal(signals[0].document_type, "4");
    assert.equal(signals[0].plan_flag, 1);

    const [item] = listFilings(db);
    assert.equal(item.state, "parsed");
    assert.equal(item.accession, PLAN_SALE.accession);
    assert.equal(item.form_type, "4");
    assert.equal(item.reject_reason, null);
    assert.equal(item.provenance_url, PLAN_SALE.sourceUrl);

    const issuer = db.prepare("SELECT * FROM issuers WHERE ticker = 'MASS'").get();
    assert.equal(issuer.cik, "0001555279");
    const actor = db.prepare("SELECT * FROM actors WHERE id = 'owner:0001836988'").get();
    assert.equal(actor.name, "Brown Christopher D.");
    assert.equal(actor.role, "director");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM actor_roles WHERE actor_cik = '0001836988'").get().n, 1);
  } finally {
    db.close();
  }
});

test("a filing with absent XML is kept as a typed rejection", () => {
  const db = liveDb();
  try {
    const outcome = storeFiling(db, { ...PLAN_SALE, accession: "0001555279-26-000009", rawXml: null });
    assert.equal(outcome.state, "rejected");
    assert.equal(outcome.rejection.code, "absent_xml");
    const items = listFilings(db, { state: "rejected" });
    assert.equal(items.length, 1);
    assert.match(items[0].reject_reason, /no raw XML/);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 0);
  } finally {
    db.close();
  }
});

test("a malformed filing records the parser reason without failing", () => {
  const db = liveDb();
  try {
    const outcome = storeFiling(db, { ...PLAN_SALE, accession: "0001555279-26-000010", rawXml: fixture("malformed.xml") });
    assert.equal(outcome.state, "rejected");
    assert.equal(outcome.rejection.code, "malformed_xml");
    const { rejected, parsed } = filingCounts(db);
    assert.equal(rejected, 1);
    assert.equal(parsed, 0);
  } finally {
    db.close();
  }
});

test("storing the same accession twice keeps one inbox row and one signal", () => {
  const db = liveDb();
  try {
    storeFiling(db, PLAN_SALE);
    storeFiling(db, PLAN_SALE);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 1);
  } finally {
    db.close();
  }
});

test("a joint filing stores every owner as an actor and leads with the first", () => {
  const db = liveDb();
  try {
    const outcome = storeFiling(db, {
      accession: "0000902664-26-004395",
      cik: "0001823608",
      ticker: "AMAL",
      formType: "4",
      filedAt: "2026-12-01T21:15:00.000Z",
      fetchedAt: "2026-12-10T18:00:00.000Z",
      rawXml: fixture("joint-amal.xml"),
      rawPath: "data/raw/0000902664-26-004395.xml"
    });
    assert.equal(outcome.state, "parsed");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM actors").get().n, 10);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM actor_roles").get().n, 10);
    const signals = db.prepare("SELECT * FROM signals").all();
    assert.equal(signals.length, 1);
    assert.equal(signals[0].actor_id, "owner:0002008869");
    assert.equal(JSON.parse(signals[0].co_owner_json).length, 9);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM issuers WHERE ticker = 'AMAL'").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM actor_roles WHERE issuer_cik = '0001823608'").get().n, 10);
  } finally {
    db.close();
  }
});

test("a stub issuer follows the newest filing CIK, a populated issuer keeps its data", () => {
  const db = liveDb();
  try {
    const xml = fixture("sale-cvco.xml");
    storeFiling(db, { ...PLAN_SALE, accession: "0000000000-26-000001", rawXml: xml });
    const first = db.prepare("SELECT * FROM issuers WHERE ticker = 'CVCO'").get();
    assert.equal(first.cik, "0000278166");
    assert.equal(first.price, 0, "prices are ticket 06; the stub is honest about zero");

    storeFiling(db, {
      ...PLAN_SALE,
      accession: "0000000000-26-000002",
      rawXml: xml.replaceAll("0000278166", "0000278167")
    });
    const stub = db.prepare("SELECT * FROM issuers WHERE ticker = 'CVCO'").get();
    assert.equal(db.prepare("SELECT COUNT(*) n FROM issuers WHERE ticker = 'CVCO'").get().n, 1);
    assert.equal(stub.cik, "0000278167", "a zero-price stub tracks the latest filing CIK");

    db.prepare(`INSERT INTO issuers(ticker,name,sector,industry,cik,market_cap,float_shares,avg_volume,price,price_5d_ago,description)
      VALUES('CVCO2','Populated Co','Software','Testing','0000099999',900,10,10,42,41,'real row')`).run();
    storeFiling(db, {
      ...PLAN_SALE,
      accession: "0000000000-26-000003",
      rawXml: xml.replaceAll("0000278166", "0000278170").replaceAll("CVCO", "CVCO2")
    });
    const populated = db.prepare("SELECT * FROM issuers WHERE ticker = 'CVCO2'").get();
    assert.equal(populated.cik, "0000099999");
    assert.equal(populated.price, 42);
    assert.equal(populated.market_cap, 900);
  } finally {
    db.close();
  }
});

test("an amendment records its original-submission date and form type", () => {
  const db = liveDb();
  try {
    const outcome = storeFiling(db, {
      accession: "0001104659-26-134843",
      cik: "0001898718",
      formType: "4/A",
      filedAt: "2026-12-04T21:00:00.000Z",
      fetchedAt: "2026-12-10T18:00:00.000Z",
      rawXml: fixture("amendment-gmrs-0001104659-26-134843.xml"),
      rawPath: "data/raw/0001104659-26-134843.xml",
      sourceUrl: "https://www.sec.gov/Archives/edgar/data/1654465/000110465926134843/tm2631245-1_4aseq1.xml"
    });
    assert.equal(outcome.state, "parsed");
    assert.equal(outcome.amendment_of, null, "the original was never stored, so no accession matches");
    const [item] = listFilings(db);
    assert.equal(item.form_type, "4/A");
    assert.equal(item.amendment_of, null);
    assert.equal(item.original_submission_date, "2026-09-15");
    assert.equal(item.ticker, "GMRS");
    const signal = db.prepare("SELECT * FROM signals").get();
    assert.equal(signal.document_type, "4/A");
    assert.equal(signal.num_owners ?? signal.co_owner_json, "[]");
  } finally {
    db.close();
  }
});



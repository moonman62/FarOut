import { test } from "node:test";
import assert from "node:assert/strict";
import { createSecTransport, companyConceptUrl, dailyIndexJsonUrl, companyIndexUrl, SecTransportError, submissionsUrl } from "../src/sec.js";

const CIK = "0001555279";
const ACCESSION = "0001836988-26-000033";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** A fake clock: sleeps advance time instead of waiting, so pacing is asserted exactly. */
function fakeClock() {
  const state = { at: 0, sleeps: [] };
  return {
    sleeps: state.sleeps,
    get at() { return state.at; },
    set at(value) { state.at = value; },
    now: () => state.at,
    sleep: async (ms) => { state.sleeps.push(ms); state.at += ms; }
  };
}

function transportWith(fetchImpl, clock = fakeClock()) {
  return {
    transport: createSecTransport({ fetchImpl: async (...args) => { clock.at += 5; return fetchImpl(...args); }, now: clock.now, sleep: clock.sleep, userAgent: "FarOut/0.2 (test; dev@example.com)" }),
    clock
  };
}

test("requests declare the User-Agent and are paced a second apart", async () => {
  const headers = [];
  const fetched = [];
  const { transport, clock } = transportWith(async (url, init) => {
    fetched.push(url);
    headers.push(init.headers);
    return jsonResponse({ filings: { recent: {} } });
  });

  await transport.submissions(CIK);
  await transport.submissions(CIK);

  assert.equal(headers.length, 2);
  assert.equal(fetched[0], "https://data.sec.gov/submissions/CIK0001555279.json");
  for (const header of headers) assert.equal(header["User-Agent"], "FarOut/0.2 (test; dev@example.com)");
  assert.deepEqual(clock.sleeps, [995], "the second request waits out the 1 s interval");
});

test("the dated company index is fetched from the quarter folder, and its absence is null", async () => {
  const fetched = [];
  const { transport } = transportWith(async (url) => {
    fetched.push(url);
    return url.endsWith(".idx") ? new Response("index body", { status: 200 }) : new Response("gone", { status: 404 });
  });
  assert.equal(companyIndexUrl("2026-12-10"), "https://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/company.20261210.idx");
  assert.equal(dailyIndexJsonUrl("2026-12-10"), "https://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/index.20261210.json");
  assert.equal(await transport.companyIndex("2026-12-10"), "index body");
  assert.equal(fetched[0], "https://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/company.20261210.idx");
});

test("an absent JSON index fallback is null rather than a thrown 404", async () => {
  const { transport } = transportWith(async () => new Response("gone", { status: 404 }));
  assert.equal(await transport.dailyIndexJson("2026-12-10"), null);
});

test("a 429 is retried with exponential backoff and then succeeds", async () => {
  let calls = 0;
  const { transport, clock } = transportWith(async () => {
    calls++;
    return calls === 1 ? new Response("slow down", { status: 429 }) : jsonResponse({ filings: { recent: {} } });
  });

  const body = await transport.submissions(CIK);
  assert.deepEqual(body, { filings: { recent: {} } });
  assert.equal(calls, 2);
  assert.deepEqual(clock.sleeps, [1000], "the pacing plus backoff has already elapsed");
});

test("a 404 surfaces as a typed transport error with its status", async () => {
  const { transport } = transportWith(async () => new Response("gone", { status: 404 }));
  await assert.rejects(transport.submissions(CIK), (err) => {
    assert.ok(err instanceof SecTransportError);
    assert.equal(err.status, 404);
    return true;
  });
});

test("a 400 is not retried", async () => {
  let calls = 0;
  const { transport } = transportWith(async () => { calls++; return new Response("bad", { status: 400 }); });
  await assert.rejects(transport.submissions(CIK), /HTTP 400/);
  assert.equal(calls, 1);
});

test("the shares-outstanding concept is read from data.sec.gov, and an absent one is null", async () => {
  const fetched = [];
  const { transport } = transportWith(async (url) => {
    fetched.push(url);
    return url.includes("CIK0001555279")
      ? jsonResponse({ units: { shares: [{ end: "2026-11-15", val: 5 }] } })
      : new Response("gone", { status: 404 });
  });
  assert.equal(
    companyConceptUrl(CIK),
    "https://data.sec.gov/api/xbrl/companyconcept/CIK0001555279/dei/EntityCommonStockSharesOutstanding.json"
  );
  assert.deepEqual(await transport.companyConcept(CIK), { units: { shares: [{ end: "2026-11-15", val: 5 }] } });
  assert.equal(await transport.companyConcept("0000000001"), null);
  assert.deepEqual(fetched, [
    "https://data.sec.gov/api/xbrl/companyconcept/CIK0001555279/dei/EntityCommonStockSharesOutstanding.json",
    "https://data.sec.gov/api/xbrl/companyconcept/CIK0000000001/dei/EntityCommonStockSharesOutstanding.json"
  ]);
});

test("the raw XML is chosen ahead of the rendered XSL copy", async () => {
  const fetched = [];
  const { transport } = transportWith(async (url) => {
    fetched.push(url);
    if (url.endsWith("index.json")) {
      return jsonResponse({
        directory: {
          item: [
            { name: "xslF345X06/form4.xml", type: "4" },
            { name: "form4-12042026_041208.xml", type: "4" }
          ]
        }
      });
    }
    return new Response("<ownershipDocument/>", { status: 200, headers: { "Content-Type": "application/xml" } });
  });

  const document = await transport.fetchAccession(CIK, ACCESSION);
  assert.equal(document.name, "form4-12042026_041208.xml");
  assert.equal(document.url, "https://www.sec.gov/Archives/edgar/data/1555279/000183698826000033/form4-12042026_041208.xml");
  assert.equal(document.xml, "<ownershipDocument/>");
  assert.deepEqual(fetched, [
    "https://www.sec.gov/Archives/edgar/data/1555279/000183698826000033/index.json",
    "https://www.sec.gov/Archives/edgar/data/1555279/000183698826000033/form4-12042026_041208.xml"
  ]);
});

test("an accession directory with no XML yields a null document", async () => {
  const { transport } = transportWith(async (url) => {
    if (url.endsWith("index.json")) return jsonResponse({ directory: { item: [{ name: "form4.htm", type: "4" }] } });
    return new Response("nope", { status: 404 });
  });
  const document = await transport.fetchAccession(CIK, ACCESSION);
  assert.deepEqual(document, { xml: null, name: null, url: null });
});

test("a submissions history page is fetched by its verbatim EDGAR name", async () => {
  const fetched = [];
  const { transport } = transportWith(async (url) => {
    fetched.push(url);
    return jsonResponse({ filings: [] });
  });
  await transport.submissionsPage(CIK, "CIK0001555279-filings-2025.json");
  assert.deepEqual(fetched, ["https://data.sec.gov/submissions/CIK0001555279-filings-2025.json"]);
});

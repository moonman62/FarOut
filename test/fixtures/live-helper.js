// Shared live-mode fixtures for the agent-parity suite. One hand-written Form 4 shape, a fake SEC
// transport and an in-memory live database: no test in this file reaches the network.

import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { openDb } from "../../src/db.js";
import { createApp } from "../../src/server.js";
import { form4Source } from "../../src/sources/form4.js";
import { loadOrCreateKey, currentKey } from "../../src/auth.js";

export const OPEN = new Date("2026-12-10T22:00:00Z"); // Thursday, 17:00 in New York
export const ACME = "0000000010";
export const BETA = "0000000020";
export const ACCESSION = "0000000010-26-000001";

let keyFile = null;

/** One process-wide throwaway key file; the test runner cleans it up per file via `keys()`. */
export function keys() {
  if (!keyFile) {
    keyFile = new URL(`../../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url)
      .pathname.replace(/^\/([A-Za-z]:)/, "$1");
    loadOrCreateKey(keyFile);
  }
  return { path: keyFile, cleanup: () => { if (existsSync(keyFile)) unlinkSync(keyFile); } };
}

/** A Form 4 of the shape the parser accepts. `rows` are non-derivative transactions. */
export function form4({
  ticker = "ACME",
  cik = ACME,
  ownerCik = "0000000099",
  ownerName = "Ada Boss",
  role = "ceo",
  rows = [{ code: "P", shares: 10_000, price: 100, date: "2026-12-09" }],
  accepted = "2026-12-10T21:00:00.000Z",
  documentType = "4",
  originalDate = null,
  period = "2026-12-09"
}) {
  const relationship = role === "ceo"
    ? "<isDirector>0</isDirector><isOfficer>1</isOfficer><isTenPercentOwner>0</isTenPercentOwner><isOther>0</isOther><officerTitle>Chief Executive Officer</officerTitle>"
    : "<isDirector>1</isDirector><isOfficer>0</isOfficer><isTenPercentOwner>0</isTenPercentOwner><isOther>0</isOther><officerTitle></officerTitle>";
  const rowXml = rows.map((row) => `
        <nonDerivativeTransaction>
            <securityTitle><value>Common Stock</value></securityTitle>
            <transactionDate><value>${row.date}</value></transactionDate>
            <transactionCoding>
                <transactionFormType>4</transactionFormType>
                <transactionCode>${row.code}</transactionCode>
                <equitySwapInvolved>0</equitySwapInvolved>
            </transactionCoding>
            <transactionAmounts>
                <transactionShares><value>${row.shares}</value></transactionShares>
                ${row.price == null ? "" : `<transactionPricePerShare><value>${row.price}</value></transactionPricePerShare>`}
                <transactionAcquiredDisposedCode><value>${row.code === "P" ? "A" : "D"}</value></transactionAcquiredDisposedCode>
            </transactionAmounts>
            <postTransactionAmounts>
                <sharesOwnedFollowingTransaction><value>${row.shares * 2}</value></sharesOwnedFollowingTransaction>
            </postTransactionAmounts>
            <ownershipNature>
                <directOrIndirectOwnership><value>D</value></directOrIndirectOwnership>
            </ownershipNature>
        </nonDerivativeTransaction>`).join("");

  return `<?xml version="1.0"?>
<ownershipDocument>
    <schemaVersion>X0609</schemaVersion>
    <documentType>${documentType}</documentType>
    <periodOfReport>${period}</periodOfReport>
    ${documentType === "4/A" ? `<dateOfOriginalSubmission>${originalDate ?? "2026-12-09"}</dateOfOriginalSubmission>` : ""}
    <issuer>
        <issuerCik>${cik}</issuerCik>
        <issuerName>${ticker} Industries, Inc.</issuerName>
        <issuerTradingSymbol>${ticker}</issuerTradingSymbol>
    </issuer>
    <reportingOwner>
        <reportingOwnerId>
            <rptOwnerCik>${ownerCik}</rptOwnerCik>
            <rptOwnerName>${ownerName}</rptOwnerName>
        </reportingOwnerId>
        <reportingOwnerRelationship>${relationship}</reportingOwnerRelationship>
    </reportingOwner>
    <aff10b5One>0</aff10b5One>
    <nonDerivativeTable>${rowXml}
    </nonDerivativeTable>
    <derivativeTable></derivativeTable>
</ownershipDocument>`;
}

export function feed(entries) {
  const filings = entries.map((entry) => ({ form: "4", acceptance: "2026-12-10T21:00:00.000Z", ...entry }));
  return {
    name: "ACME INDUSTRIES, INC.",
    filings: {
      recent: {
        accessionNumber: filings.map((f) => f.accession),
        form: filings.map((f) => f.form),
        acceptanceDateTime: filings.map((f) => f.acceptance),
        filingDate: filings.map((f) => f.acceptance.slice(0, 10)),
        primaryDocument: filings.map(() => "form4.xml")
      }
    }
  };
}

export function fakeSec({ submissions = {}, documents = {} } = {}) {
  const calls = [];
  return {
    calls,
    async submissions(cik) {
      calls.push({ kind: "submissions", cik });
      if (submissions[cik] instanceof Error) throw submissions[cik];
      if (!(cik in submissions)) throw Object.assign(new Error("HTTP 404"), { status: 404 });
      return submissions[cik];
    },
    async fetchAccession(cik, accession) {
      calls.push({ kind: "accession", cik, accession });
      if (!(accession in documents)) throw Object.assign(new Error("HTTP 404"), { status: 404 });
      return {
        xml: documents[accession],
        name: `${accession}.xml`,
        url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession}/form4.xml`
      };
    }
  };
}

export function liveDb({ watch = ["ACME"], universe = [[ACME, "ACME"]] } = {}) {
  const db = openDb(":memory:", { mode: "live" });
  const at = OPEN.toISOString();
  for (const [cik, ticker] of universe) {
    db.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
      VALUES(?,?,?,'Nasdaq','committed',?,?)`).run(cik, ticker, `${ticker} Inc`, at, at);
  }
  for (const ticker of watch) {
    db.prepare("INSERT INTO watchlist(ticker, note, created_at) VALUES(?,?,?)").run(ticker, null, at);
  }
  return db;
}

export const baseOptions = (transport, over = {}) => ({ transport, sources: [form4Source], now: OPEN, rawDir: null, ...over });

/** An authenticated loopback client bound to one in-memory database. */
export async function serve(db) {
  const server = createApp({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, init = {}) => {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: { "X-API-Key": currentKey(), "content-type": "application/json", ...(init.headers ?? {}) },
      body: init.body ? JSON.stringify(init.body) : undefined
    });
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: response.status, json, text };
  };
  return {
    call,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

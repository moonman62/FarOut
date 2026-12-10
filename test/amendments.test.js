import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openDb } from "../src/db.js";
import { buildDossier } from "../src/dossier.js";
import { getFiling, storeFiling } from "../src/filings.js";
import { signalsForIssuer } from "../src/repo.js";

const NOW = new Date("2026-12-10T18:00:00Z");
const GMRS = "0001898718";
const OWNER = "0001654465";

const AMENDMENT = readFileSync(new URL("./fixtures/form4/amendment-gmrs-0001104659-26-134843.xml", import.meta.url), "utf8");
const ORIGINAL = readFileSync(new URL("./fixtures/form4/gmrs-original.xml", import.meta.url), "utf8");
const WITHDRAWAL = readFileSync(new URL("./fixtures/form4/withdrawal-amendment.xml", import.meta.url), "utf8");
const WITHDRAWN_ORIGINAL = readFileSync(new URL("./fixtures/form4/withdrawal-original.xml", import.meta.url), "utf8");

const ORIGINAL_ACCESSION = "0001104659-26-120001";
const AMENDMENT_ACCESSION = "0001104659-26-134843";

function liveDb() {
  return openDb(":memory:", { mode: "live" });
}

function storeOriginal(db) {
  return storeFiling(db, {
    accession: ORIGINAL_ACCESSION,
    cik: GMRS,
    ticker: "GMRS",
    formType: "4",
    filedAt: "2026-09-15T20:00:00.000Z",
    fetchedAt: NOW.toISOString(),
    rawXml: ORIGINAL
  });
}

function storeAmendment(db) {
  return storeFiling(db, {
    accession: AMENDMENT_ACCESSION,
    cik: GMRS,
    ticker: "GMRS",
    formType: "4/A",
    filedAt: "2026-12-04T21:00:00.000Z",
    fetchedAt: NOW.toISOString(),
    rawXml: AMENDMENT
  });
}

test("a restatement amendment supersedes the original rows and leaves the index count identical", () => {
  const db = liveDb();
  try {
    storeOriginal(db);
    const indexBefore = signalsForIssuer(db, "GMRS");
    assert.equal(indexBefore.length, 1, "the original's one supported row is the only signal");

    const outcome = storeAmendment(db);
    assert.equal(outcome.state, "parsed");

    const rows = db.prepare("SELECT accession, superseded_by, withdrawn_at, status FROM signals ORDER BY id").all();
    assert.equal(rows.length, 2, "the original row is retained beside the amendment row");
    const retained = rows.find((row) => row.accession === ORIGINAL_ACCESSION);
    assert.equal(retained.superseded_by, AMENDMENT_ACCESSION);
    assert.equal(retained.withdrawn_at, null);
    const restated = rows.find((row) => row.accession === AMENDMENT_ACCESSION);
    assert.equal(restated.superseded_by, null);
    assert.equal(restated.status, "open");
    const indexAfter = signalsForIssuer(db, "GMRS");
    assert.equal(indexAfter.length, 1, "the restated row replaces, never adds");
    assert.equal(indexAfter[0].accession, AMENDMENT_ACCESSION);

    const originalInbox = getFiling(db, ORIGINAL_ACCESSION);
    assert.equal(originalInbox.state, "superseded");
    assert.equal(originalInbox.superseded_by, AMENDMENT_ACCESSION);
    const amendmentInbox = getFiling(db, AMENDMENT_ACCESSION);
    assert.equal(amendmentInbox.state, "parsed");
    assert.equal(amendmentInbox.amendment_of, ORIGINAL_ACCESSION);
    assert.equal(amendmentInbox.original_submission_date, "2026-09-15");
  } finally {
    db.close();
  }
});

test("a withdrawing amendment supersedes the whole original and removes the missing row", () => {
  const db = liveDb();
  try {
    storeFiling(db, {
      accession: "0001104659-26-110001",
      cik: GMRS,
      ticker: "GMRS",
      formType: "4",
      filedAt: "2026-08-11T20:00:00.000Z",
      fetchedAt: NOW.toISOString(),
      rawXml: WITHDRAWN_ORIGINAL
    });
    assert.equal(signalsForIssuer(db, "GMRS").length, 2);

    storeFiling(db, {
      accession: "0001104659-26-110002",
      cik: GMRS,
      ticker: "GMRS",
      formType: "4/A",
      filedAt: "2026-09-01T20:00:00.000Z",
      fetchedAt: NOW.toISOString(),
      rawXml: WITHDRAWAL
    });

    const index = signalsForIssuer(db, "GMRS");
    assert.equal(index.length, 1, "only the restated row remains in the index");
    assert.equal(index[0].accession, "0001104659-26-110002");
    assert.equal(index[0].shares, 92680);

    const all = db.prepare("SELECT shares, superseded_by FROM signals WHERE accession = ? ORDER BY shares").all("0001104659-26-110001");
    assert.deepEqual(all.map((row) => row.superseded_by), ["0001104659-26-110002", "0001104659-26-110002"]);

    const inbox = getFiling(db, "0001104659-26-110001");
    assert.equal(inbox.state, "superseded");
    assert.match(inbox.note, /1 row\(s\) restated, 1 withdrawn/);
    assert.equal(getFiling(db, "0001104659-26-110002").amendment_of, "0001104659-26-110001");
  } finally {
    db.close();
  }
});

test("an amendment with a different owner or period does not supersede", () => {
  for (const [label, mutate] of [
    ["owner", (xml) => xml.replaceAll("0001654465", "0009999999")],
    ["period", (xml) => xml.replace("<periodOfReport>2026-09-14</periodOfReport>", "<periodOfReport>2026-09-13</periodOfReport>")]
  ]) {
    const db = liveDb();
    try {
      storeOriginal(db);
      storeFiling(db, {
        accession: AMENDMENT_ACCESSION,
        cik: GMRS,
        ticker: "GMRS",
        formType: "4/A",
        filedAt: "2026-12-04T21:00:00.000Z",
        fetchedAt: NOW.toISOString(),
        rawXml: mutate(AMENDMENT)
      });
      assert.equal(signalsForIssuer(db, "GMRS").length, 2, `${label} mismatch leaves both filings counting`);
      assert.equal(db.prepare("SELECT superseded_by FROM signals WHERE accession = ?").get(ORIGINAL_ACCESSION).superseded_by, null);
      assert.equal(getFiling(db, AMENDMENT_ACCESSION).amendment_of, null);
      assert.equal(getFiling(db, AMENDMENT_ACCESSION).original_submission_date, "2026-09-15", "the date is still recorded");
    } finally {
      db.close();
    }
  }
});

test("the brief names superseded rows so a reader knows the index is narrower than history", () => {
  const db = liveDb();
  try {
    storeOriginal(db);
    storeAmendment(db);
    const dossier = buildDossier(db, "GMRS", NOW);
    const unknowns = dossier.brief.unknowns.join(" ");
    assert.match(unknowns, /1 amended or withdrawn row/);
    assert.match(unknowns, /excluded from the index/);
    assert.equal(dossier.lens_counts.insiders, 1, "the count is the index, not the history");
  } finally {
    db.close();
  }
});

test("a refetch of both accessions after a backfill keeps one index row and the pointers", () => {
  const db = liveDb();
  try {
    storeOriginal(db);
    storeAmendment(db);

    storeOriginal(db);
    storeAmendment(db);

    assert.equal(db.prepare("SELECT COUNT(*) n FROM signals").get().n, 2, "no duplicate rows");
    assert.equal(signalsForIssuer(db, "GMRS").length, 1);
    const originalInbox = getFiling(db, ORIGINAL_ACCESSION);
    assert.equal(originalInbox.state, "superseded");
    assert.equal(originalInbox.superseded_by, AMENDMENT_ACCESSION);
    const amendmentInbox = getFiling(db, AMENDMENT_ACCESSION);
    assert.equal(amendmentInbox.state, "parsed");
    assert.equal(amendmentInbox.amendment_of, ORIGINAL_ACCESSION);
  } finally {
    db.close();
  }
});

/** Follow every supersession pointer to its terminus; a cycle would never terminate. */
function assertAcyclic(db) {
  const pointers = new Map(
    db.prepare("SELECT accession, superseded_by FROM signals WHERE superseded_by IS NOT NULL").all()
      .map((row) => [row.accession, row.superseded_by])
  );
  for (const start of pointers.keys()) {
    const seen = new Set();
    let cursor = start;
    while (pointers.has(cursor)) {
      assert.ok(!seen.has(cursor), `supersession cycle at ${cursor}`);
      seen.add(cursor);
      cursor = pointers.get(cursor);
    }
  }
}

function storeAmendmentAs(db, accession, filedAt) {
  return storeFiling(db, {
    accession,
    cik: GMRS,
    ticker: "GMRS",
    formType: "4/A",
    filedAt,
    fetchedAt: NOW.toISOString(),
    rawXml: AMENDMENT
  });
}

test("refetching an older amendment leaves the newer one current and the pointers acyclic", () => {
  const db = liveDb();
  const OLDER = "0001104659-26-130001";
  const NEWER = "0001104659-26-134843";
  try {
    storeOriginal(db);
    storeAmendmentAs(db, OLDER, "2026-12-03T21:00:00.000Z");
    storeAmendmentAs(db, NEWER, "2026-12-04T21:00:00.000Z");

    // The backfill or a rewound cursor offers the older amendment again after the newer one landed.
    storeAmendmentAs(db, OLDER, "2026-12-03T21:00:00.000Z");

    const current = db.prepare("SELECT accession FROM signals WHERE superseded_by IS NULL ORDER BY accession").all();
    assert.deepEqual(current.map((row) => row.accession), [NEWER], "only the newest document is current");
    assert.equal(
      db.prepare("SELECT superseded_by FROM signals WHERE accession = ?").get(OLDER).superseded_by,
      NEWER,
      "the older amendment stays superseded by the newer one"
    );
    assert.equal(
      db.prepare("SELECT superseded_by FROM signals WHERE accession = ?").get(ORIGINAL_ACCESSION).superseded_by,
      NEWER
    );
    assert.equal(getFiling(db, OLDER).state, "superseded");
    assert.equal(getFiling(db, OLDER).superseded_by, NEWER);
    assert.equal(getFiling(db, NEWER).state, "parsed");
    assertAcyclic(db);
  } finally {
    db.close();
  }
});

test("equal submission times settle deterministically: the higher accession wins and nothing cycles", () => {
  const db = liveDb();
  const LOWER = "0001104659-26-130001";
  const HIGHER = "0001104659-26-130002";
  const filedAt = "2026-12-04T21:00:00.000Z";
  try {
    storeOriginal(db);
    storeAmendmentAs(db, LOWER, filedAt);
    storeAmendmentAs(db, HIGHER, filedAt);
    storeAmendmentAs(db, LOWER, filedAt);

    const current = db.prepare("SELECT accession FROM signals WHERE superseded_by IS NULL ORDER BY accession").all();
    assert.deepEqual(current.map((row) => row.accession), [HIGHER], "one current document, chosen deterministically");
    assert.equal(db.prepare("SELECT superseded_by FROM signals WHERE accession = ?").get(LOWER).superseded_by, HIGHER);
    assert.equal(getFiling(db, HIGHER).state, "parsed");
    assert.equal(getFiling(db, LOWER).state, "superseded");
    assertAcyclic(db);
  } finally {
    db.close();
  }
});

test("original plus amendment never sum into extra conviction", () => {
  const paired = liveDb();
  const amendedOnly = liveDb();
  try {
    storeOriginal(paired);
    storeAmendment(paired);

    storeFiling(amendedOnly, {
      accession: AMENDMENT_ACCESSION,
      cik: GMRS,
      ticker: "GMRS",
      formType: "4/A",
      filedAt: "2026-12-04T21:00:00.000Z",
      fetchedAt: NOW.toISOString(),
      rawXml: AMENDMENT
    });

    const pairedDossier = buildDossier(paired, "GMRS", NOW);
    const onlyDossier = buildDossier(amendedOnly, "GMRS", NOW);
    assert.equal(pairedDossier.signals.length, 1);
    assert.equal(pairedDossier.score.signal_count, 1);
    assert.equal(pairedDossier.score.aix, onlyDossier.score.aix);
    assert.equal(pairedDossier.score.confidence, onlyDossier.score.confidence);

    const actorSignals = paired.prepare("SELECT COUNT(*) n FROM signals WHERE actor_id = ?").get(`owner:${OWNER}`).n;
    assert.equal(actorSignals, 2, "history keeps both rows");
  } finally {
    paired.close();
    amendedOnly.close();
  }
});

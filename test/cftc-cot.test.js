// The COT source: which Friday is due, one candidate per week, and a store that writes before any
// signal exists.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openDb } from "../src/db.js";
import { readZipEntry } from "../src/zip.js";
import { descriptor, discover, dueReport, parse, store, cftcCotSource } from "../src/sources/cftc-cot.js";
import { validateSource } from "../src/sources/contract.js";
import { cotObservation, latestCotReport, openInterestOn } from "../src/repo.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/cot/f_year.zip", import.meta.url));
const ZIP = readFileSync(FIXTURE);

test("the source registers as a periodic futures source with a zip document", () => {
  const validated = validateSource(cftcCotSource);
  assert.equal(validated.descriptor.lens, "futures");
  assert.equal(validated.descriptor.lag_kind, "periodic");
  assert.equal(validated.document.extension, "zip");
  assert.equal(validated.descriptor.eligibility_rule, "corroborated_or_high");
});

test("the due report is the newest published Friday, never yesterday mid-Friday", () => {
  assert.deepEqual(dueReport(new Date("2026-12-12T12:00:00Z")), { publication: "2026-12-11", as_of: "2026-12-08" });
  assert.deepEqual(dueReport(new Date("2026-12-13T12:00:00Z")), { publication: "2026-12-11", as_of: "2026-12-08" });
  assert.deepEqual(dueReport(new Date("2026-12-08T12:00:00Z")), { publication: "2026-12-04", as_of: "2026-12-01" });
  assert.deepEqual(dueReport(new Date("2026-12-11T12:00:00Z")), { publication: "2026-12-04", as_of: "2026-12-01" });
  assert.deepEqual(dueReport(new Date("2026-12-11T22:00:00Z")), { publication: "2026-12-11", as_of: "2026-12-08" });
});

test("discovery is one candidate, carrying the as-of date, and stops at the cursor", async () => {
  const plan = await discover({ mode: "nightly", cursorFor: () => null, now: new Date("2026-12-13T12:00:00Z") });
  assert.equal(plan.polled, 1);
  const candidate = plan.subjects[0].groups[0].candidates[0];
  assert.equal(candidate.external_id, "2026-12-11");
  assert.equal(candidate.as_of, "2026-12-08");

  const done = await discover({ mode: "nightly", cursorFor: () => ({ last_accession: "2026-12-11" }), now: new Date("2026-12-13T12:00:00Z") });
  assert.equal(done.polled, 0);
});

test("a replayed candidate reads weeks it already stored", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    const first = parse(ZIP, { external_id: "2026-12-11" }, { db });
    const record = {
      candidate: { external_id: "2026-12-11", subject: "publication", form: "CFTC-COT", accepted_at: "2026-12-11T20:30:00.000Z" },
      source: { ...descriptor }, parsed: first, fetchedAt: "2026-12-11T21:00:00.000Z",
      rawPath: null, rawSha256: null, sourceUrl: "u"
    };
    store(db, record);
    const quiet = parse(ZIP, { external_id: "2026-12-11" }, { db });
    assert.equal(quiet.document.rows.length, 0, "a plain re-parse filters what is stored");
    const replay = parse(ZIP, { external_id: "2026-12-11", refetch: true }, { db });
    assert.ok(replay.document.rows.length >= 3, "a replay reads it again so signals can regenerate");
  } finally {
    db.close();
  }
});

test("a parsed archive yields the three roots", () => {
  const result = parse(ZIP, { external_id: "2026-12-11" }, {});
  assert.equal(result.ok, true);
  assert.ok(result.document.rows.length >= 3);
});

test("a malformed archive is a typed rejection, and the store holds the cursor", () => {
  assert.equal(parse(Buffer.alloc(0), {}, {}).rejection.code, "empty_archive");
  assert.equal(parse(Buffer.from("not a zip"), {}, {}).rejection.code, "malformed_archive");

  const db = openDb(":memory:", { mode: "live" });
  try {
    const record = {
      candidate: { external_id: "2026-12-11", subject: "publication", form: "CFTC-COT", accepted_at: "2026-12-11T20:30:00.000Z" },
      source: { ...descriptor }, parsed: parse(Buffer.from("junk"), {}, {}),
      fetchedAt: "2026-12-11T21:00:00.000Z", rawPath: null, rawSha256: null, sourceUrl: "u"
    };
    assert.throws(() => store(db, record), /rejected/);
    const inbox = db.prepare("SELECT state FROM filings_inbox WHERE accession = '2026-12-11'").get();
    assert.equal(inbox.state, "rejected");
  } finally {
    db.close();
  }
});

test("the store writes the categories and the open-interest series", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    const parsed = parse(ZIP, { external_id: "2026-12-11" }, { db });
    const record = {
      candidate: { external_id: "2026-12-11", subject: "publication", form: "CFTC-COT", accepted_at: "2026-12-11T20:30:00.000Z" },
      source: { ...descriptor }, parsed, fetchedAt: "2026-12-11T21:00:00.000Z",
      rawPath: null, rawSha256: null, sourceUrl: "https://www.cftc.gov/x.zip"
    };
    store(db, record);
    assert.equal(latestCotReport(db, "GC"), "2026-12-08");
    assert.ok(cotObservation(db, "GC", "2026-12-08").swap.short > 0);
    assert.ok(openInterestOn(db, "GC", "2026-12-08") > 0);
    const note = db.prepare("SELECT note FROM filings_inbox WHERE accession = '2026-12-11'").get().note;
    assert.match(note, /untracked market/);

    const again = parse(ZIP, { external_id: "2026-12-11" }, { db });
    assert.equal(again.ok, true);
    assert.equal(again.document.rows.length, 0, "a stored week is filtered out on re-parse");
  } finally {
    db.close();
  }
});

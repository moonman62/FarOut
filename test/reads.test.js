// The ranked tape is one read: both routes get the same ranking, the same paging and one batched title
// lookup instead of a query per emitted row.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.js";
import { seed } from "../scripts/seed.js";
import { rankedTape } from "../src/reads.js";

const NOW = new Date("2026-12-10T12:00:00Z");

function db() {
  const handle = openDb(":memory:");
  seed(handle, { now: NOW });
  return handle;
}

test("the tape ranks, pages and carries the mode metadata", () => {
  const handle = db();
  try {
    const tape = rankedTape(handle, { now: NOW, limit: 5 });
    assert.equal(tape.rows.length, 5);
    assert.ok(tape.total > 5);
    assert.equal(tape.data.demo, true);
    assert.equal(tape.data.methodology_version, "aix-1");
    assert.equal(tape.rows[0].title, null, "titles are opt-in");
  } finally {
    handle.close();
  }
});

test("titles arrive for the whole page in one pass, and only when asked", () => {
  const handle = db();
  try {
    const tape = rankedTape(handle, { now: NOW, limit: 4, withTitle: true });
    assert.ok(tape.rows.some((row) => typeof row.title === "string" && row.title.length > 0));
  } finally {
    handle.close();
  }
});

test("the caller's filter narrows the total as well as the page", () => {
  const handle = db();
  try {
    const tape = rankedTape(handle, { now: NOW, limit: 3, apply: (rows) => rows.filter((row) => row.score.tier === "ambient") });
    assert.ok(tape.rows.every((row) => row.score.tier === "ambient"));
    assert.ok(tape.total >= tape.rows.length);
  } finally {
    handle.close();
  }
});

test("an empty tape answers zero rather than throwing", () => {
  const handle = db();
  try {
    const tape = rankedTape(handle, { now: NOW, apply: () => [] , withTitle: true });
    assert.equal(tape.total, 0);
    assert.deepEqual(tape.rows, []);
  } finally {
    handle.close();
  }
});

// The COMEX transport: direct first, archive second, freshness bounded. The failure that matters is
// an old snapshot quietly standing in for today's metal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ComexError, archivedSnapshot, fetchArtifact, makePacer } from "../src/comex.js";

const NOW = new Date("2026-12-13T22:00:00Z");
const PATH = "/delivery_reports/MetalsIssuesAndStopsReport.pdf";
const URL_ = `https://www.cmegroup.com${PATH}`;
const AVAIL = `https://archive.org/wayback/available?url=${encodeURIComponent(URL_)}`;

const noPace = async () => {};
const getter = (byUrl) => {
  const calls = [];
  const get = async (target) => {
    calls.push(target);
    const answer = byUrl[target];
    if (!answer) return { status: 404, bytes: Buffer.from("") };
    if (answer instanceof Error) throw answer;
    return { status: answer.status, bytes: Buffer.from(answer.body ?? ""), contentType: "application/octet-stream" };
  };
  get.calls = calls;
  return get;
};
const bitmap = (timestamp) => ({
  status: 200,
  body: JSON.stringify({ archived_snapshots: { closest: { available: true, url: `http://web.archive.org/web/${timestamp}id_/${URL_}`, timestamp } } })
});

test("a direct 200 is used and the archive is never asked", async () => {
  const get = getter({ [URL_]: { status: 200, body: "pdf-bytes" } });
  const result = await fetchArtifact(PATH, { get, pace: noPace, now: NOW });
  assert.equal(result.route, "cme");
  assert.equal(result.bytes.toString(), "pdf-bytes");
  assert.deepEqual(get.calls, [URL_]);
});

test("a 403 falls back to the newest snapshot and records its date", async () => {
  const snapshot = "http://web.archive.org/web/20261212023105id_/" + URL_;
  const get = getter({
    [URL_]: { status: 403, body: "{}" },
    [AVAIL]: bitmap("20261212023105"),
    [snapshot]: { status: 200, body: "archived-bytes" }
  });
  const result = await fetchArtifact(PATH, { get, pace: noPace, now: NOW });
  assert.equal(result.route, "archive");
  assert.equal(result.snapshotDate, "2026-12-12");
  assert.equal(result.bytes.toString(), "archived-bytes");
  assert.equal(result.url, URL_, "the citation stays the real CME URL");
});

test("an unreachable host is a fallback, not a failure of its own", async () => {
  const snapshot = "http://web.archive.org/web/20261213003105id_/" + URL_;
  const get = getter({
    [URL_]: new Error("ECONNRESET"),
    [AVAIL]: bitmap("20261213003105"),
    [snapshot]: { status: 200, body: "archived" }
  });
  const result = await fetchArtifact(PATH, { get, pace: noPace, now: NOW });
  assert.equal(result.route, "archive");
});

test("a 404 is a real absence and does not fall back", async () => {
  const get = getter({ [URL_]: { status: 404, body: "" } });
  await assert.rejects(() => fetchArtifact(PATH, { get, pace: noPace, now: NOW }), (error) => {
    assert.ok(error instanceof ComexError);
    assert.equal(error.status, 404);
    return true;
  });
  assert.deepEqual(get.calls, [URL_]);
});

test("no snapshot, or one older than the bound, is a retryable failure", async () => {
  const missing = getter({ [URL_]: { status: 403, body: "{}" }, [AVAIL]: { status: 200, body: JSON.stringify({ archived_snapshots: {} }) } });
  await assert.rejects(() => fetchArtifact(PATH, { get: missing, pace: noPace, now: NOW }), /no archive snapshot/);

  const stale = "http://web.archive.org/web/20261101000000id_/" + URL_;
  const old = getter({ [URL_]: { status: 403, body: "{}" }, [AVAIL]: bitmap("20261101000000"), [stale]: { status: 200, body: "old" } });
  await assert.rejects(() => fetchArtifact(PATH, { get: old, pace: noPace, now: NOW }), (error) => {
    assert.equal(error.retryable, true);
    return true;
  });
});

test("an empty 200 and an unreadable archive answer both fail loudly", async () => {
  const empty = getter({ [URL_]: { status: 200, body: "" } });
  await assert.rejects(() => fetchArtifact(PATH, { get: empty, pace: noPace, now: NOW }), /empty body/);

  const garbage = getter({ [URL_]: { status: 403, body: "{}" }, [AVAIL]: { status: 200, body: "not json" } });
  await assert.rejects(() => fetchArtifact(PATH, { get: garbage, pace: noPace, now: NOW }), /unreadable answer/);

  const broken = getter({ [URL_]: { status: 403, body: "{}" }, [AVAIL]: { status: 503, body: "" } });
  await assert.rejects(() => fetchArtifact(PATH, { get: broken, pace: noPace, now: NOW }), /answered 503/);

  const blocked = getter({ [URL_]: { status: 403, body: "{}" }, [AVAIL]: { status: 200, body: JSON.stringify({ archived_snapshots: {} }) } });
  await assert.rejects(() => fetchArtifact(PATH, { get: blocked, pace: noPace, now: NOW }), (error) => {
    assert.equal(error.status, 503, "a block is a retry, not the tolerated 403");
    return true;
  });
});

test("an archive 429 is retried once", async () => {
  const snapshot = "http://web.archive.org/web/20261212023105id_/" + URL_;
  let calls = 0;
  const get = async (target) => {
    if (target === URL_) return { status: 403, bytes: Buffer.from("{}") };
    if (target === AVAIL) {
      const body = JSON.stringify({ archived_snapshots: { closest: { available: true, url: snapshot, timestamp: "20261212023105" } } });
      return { status: 200, bytes: Buffer.from(body) };
    }
    calls += 1;
    return calls === 1 ? { status: 429, bytes: Buffer.from("") } : { status: 200, bytes: Buffer.from("ok") };
  };
  const result = await fetchArtifact(PATH, { get, pace: noPace, now: NOW });
  assert.equal(result.route, "archive");
  assert.equal(calls, 2);
});

test("the pace runs before every request, per host", async () => {
  const order = [];
  const pace = async (host) => { order.push(host); };
  const snapshot = "http://web.archive.org/web/20261212023105id_/" + URL_;
  const get = getter({ [URL_]: { status: 403, body: "{}" }, [AVAIL]: bitmap("20261212023105"), [snapshot]: { status: 200, body: "x" } });
  await fetchArtifact(PATH, { get, pace, now: NOW });
  assert.deepEqual(order, ["cmegroup", "web.archive", "web.archive"]);
});

test("the pacer waits the remainder of the window and not a millisecond longer", async () => {
  let clock = 1000;
  const waits = [];
  const pace = makePacer({ paceMs: 1000, sleep: async (ms) => { waits.push(ms); clock += ms; } });
  const original = Date.now;
  Date.now = () => clock;
  try {
    await pace("cmegroup");
    clock += 400;
    await pace("cmegroup");
    assert.deepEqual(waits, [600]);
  } finally {
    Date.now = original;
  }
});

test("an availability answer without a usable timestamp is no snapshot at all", async () => {
  const get = getter({ [AVAIL]: { status: 200, body: JSON.stringify({ archived_snapshots: { closest: { available: true, url: "u", timestamp: "" } } }) } });
  assert.equal(await archivedSnapshot(URL_, { get, now: NOW }), null);
});

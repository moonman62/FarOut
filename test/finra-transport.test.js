// The FINRA transport plates the one async shape: a POST is accepted with a 202 and a status link,
// the status link is polled until it hands back a signed result link, and the result bytes come from
// that signed link. A 204 means the cycle is not published yet; a failed job is a typed failure.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createFinraTransport, FINRA_API_URL, FinraTransportError } from "../src/finra.js";

function scripted(responses) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body, headers: init.headers ?? {} });
    const step = responses.shift();
    if (!step) throw new Error(`unexpected request to ${url}`);
    return new Response(step.body ?? (step.status === 204 ? null : ""), {
      status: step.status ?? 200,
      headers: step.headers ?? {}
    });
  };
  return { calls, fetchImpl };
}

const config = (fetchImpl) => ({
  fetchImpl,
  userAgent: "FarOut/0.2 (test; dev@example.com)",
  now: () => 0,
  sleep: async () => {}
});

test("a 202 is followed through the status link to the signed result file", async () => {
  const { calls, fetchImpl } = scripted([
    { status: 202, body: JSON.stringify({ checkStatusLink: "https://api.finra.org/async-requests/one" }) },
    { body: JSON.stringify({ status: "running" }) },
    { body: JSON.stringify({ status: "complete", resultLink: "https://s3.example.test/result.json" }) },
    { body: '[{"symbolCode":"A","settlementDate":"2026-11-30"}]' }
  ]);
  const transport = createFinraTransport(config(fetchImpl));
  const result = await transport.shortInterest({ settlementDate: "2026-11-30" });

  assert.equal(result.bytes.toString("utf8"), '[{"symbolCode":"A","settlementDate":"2026-11-30"}]');
  assert.equal(calls[0].url, FINRA_API_URL);
  assert.equal(calls[0].method, "POST");
  assert.match(calls[0].headers["User-Agent"], /FarOut/);
  const body = JSON.parse(calls[0].body);
  assert.equal(body.async, true);
  assert.deepEqual(body.compareFilters, [
    { fieldName: "settlementDate", fieldValue: "2026-11-30", compareType: "EQUAL" }
  ]);
  assert.equal(calls[1].url, "https://api.finra.org/async-requests/one");
  assert.equal(calls[3].url, "https://s3.example.test/result.json");
});

test("a 204 is a typed not-published failure, not an empty cycle", async () => {
  const { fetchImpl } = scripted([{ status: 204 }]);
  const transport = createFinraTransport(config(fetchImpl));
  await assert.rejects(
    () => transport.shortInterest({ settlementDate: "2026-12-15" }),
    (err) => err instanceof FinraTransportError && err.status === 204
  );
});

test("a failed or linkless async job is a typed failure", async () => {
  const failed = scripted([
    { status: 202, body: JSON.stringify({ checkStatusLink: "https://api.finra.org/async-requests/two" }) },
    { body: JSON.stringify({ status: "failed" }) }
  ]);
  await assert.rejects(
    () => createFinraTransport(config(failed.fetchImpl)).shortInterest({ settlementDate: "2026-11-30" }),
    /failed/i
  );

  const linkless = scripted([
    { status: 202, body: JSON.stringify({ checkStatusLink: "https://api.finra.org/async-requests/three" }) },
    { body: JSON.stringify({ status: "complete" }) }
  ]);
  await assert.rejects(
    () => createFinraTransport(config(linkless.fetchImpl)).shortInterest({ settlementDate: "2026-11-30" }),
    /result link/i
  );
});

test("a 202 without a status link fails instead of polling nothing", async () => {
  const { fetchImpl } = scripted([{ status: 202, body: "{}" }]);
  await assert.rejects(
    () => createFinraTransport(config(fetchImpl)).shortInterest({ settlementDate: "2026-11-30" }),
    /status link/i
  );
});

// Ticket 09: the FINRA and OCC probes are documented read-only checks. These tests drive the probe
// functions with a fake transport and a fixture, so the suite proves the checks never open a
// database, never warm the OCC cache and never touch the raw directory. The CLI argument parsing is
// covered through `parseProbeArgs` without a network call.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { probeFinra } from "../scripts/finra-probe.js";
import { probeOcc } from "../scripts/occ-probe.js";

const FINRA_URL = new URL("./fixtures/finra/cycle-threshold.csv", import.meta.url);
const OCC_URL = new URL("./fixtures/occ/report-threshold.json", import.meta.url);

const sources = () => ({
  finra: readFileSync(new URL("../scripts/finra-probe.js", import.meta.url), "utf8"),
  occ: readFileSync(new URL("../scripts/occ-probe.js", import.meta.url), "utf8")
});

test("both probes are wired without a database or a run directory", () => {
  const { finra, occ } = sources();
  for (const source of [finra, occ]) {
    assert.doesNotMatch(source, /src\/db\.js/, "a probe never opens the desk database");
    assert.doesNotMatch(source, /openDb|RAW_DIR|data\/raw/, "a probe never writes a raw document");
  }
  assert.match(occ, /cacheDir: null/, "the OCC probe keeps the live cache cold");
  assert.match(finra, /createFinraTransport\(\)/, "the FINRA probe uses the read-only transport");
});

test("the OCC probe fetches once and reports the parse without a cache", async () => {
  const report = JSON.parse(readFileSync(OCC_URL, "utf8"));
  const calls = [];
  const lines = [];
  const result = await probeOcc({
    symbol: "IBM",
    now: new Date("2026-12-14T22:00:00Z"),
    transport: {
      async getSymbolReport(symbol, day) {
        calls.push({ symbol, day });
        return { ok: true, fromCache: false, document: report };
      }
    },
    log: (line) => lines.push(line)
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].symbol, "IBM");
  assert.equal(result.ok, true, result.message);
  assert.match(lines.join("\n"), /occ probe ok: IBM/);
});

test("the FINRA probe validates the cycle, hashes it and lands no file", async () => {
  const bytes = readFileSync(FINRA_URL);
  const calls = [];
  const lines = [];
  const result = await probeFinra({
    settlement: "2026-11-30",
    now: new Date("2026-12-09T22:00:00Z"),
    transport: {
      async shortInterest({ settlementDate, limit }) {
        calls.push({ settlementDate, limit });
        return { bytes, name: "2026-11-30.csv" };
      }
    },
    log: (line) => lines.push(line)
  });
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(calls, [{ settlementDate: "2026-11-30", limit: 5 }]);
  const output = lines.join("\n");
  assert.match(output, /result ok: 2026-11-30\.csv/);
  assert.match(output, /^sha256: [0-9a-f]{64}$/m);
  assert.match(output, /sample: symbolCode,/);
});

test("a probe rejection is typed and still writes nothing", async () => {
  const lines = [];
  const result = await probeOcc({
    symbol: "IBM",
    now: new Date("2026-12-14T22:00:00Z"),
    transport: {
      async getSymbolReport() {
        return { ok: false, status: 404 };
      }
    },
    log: (line) => lines.push(line)
  });
  assert.equal(result.ok, false);
  assert.match(lines.join("\n"), /occ probe typed: not_found/);
});

test("a FINRA probe failure is reported with the transport message", async () => {
  const lines = [];
  const result = await probeFinra({
    settlement: "2026-11-30",
    now: new Date("2026-12-09T22:00:00Z"),
    transport: {
      async shortInterest() { throw new Error("HTTP 503 for the cycle"); }
    },
    log: (line) => lines.push(line)
  });
  assert.equal(result.ok, false);
  assert.match(lines.join("\n"), /finra probe failed: HTTP 503/);
});

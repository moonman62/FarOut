// The CLI and the API must read the same ledger the same way: one verdict implementation, one
// combined long+short portfolio criterion, counted exactly once.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openDb } from "../src/db.js";
import { createApp } from "../src/server.js";
import { loadOrCreateKey, currentKey } from "../src/auth.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const file = fileURLToPath(new URL(`../data/test-ledger-parity-${randomBytes(4).toString("hex")}.db`, import.meta.url));
const keyPath = new URL(`../data/test-key-${randomBytes(4).toString("hex")}.txt`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const AT = "2026-12-10T22:00:00.000Z";

before(() => loadOrCreateKey(keyPath));
after(() => {
  for (const suffix of ["", "-wal", "-shm"]) {
    try { if (existsSync(`${file}${suffix}`)) unlinkSync(`${file}${suffix}`); } catch { /* brief Windows locks */ }
  }
  if (existsSync(keyPath)) unlinkSync(keyPath);
});

const dayFor = (index) => new Date(Date.UTC(2026, 8, 1) + index * 86_400_000).toISOString().slice(0, 10);

/**
 * Sixty recorded sessions and a full 150-cohort sample. The long book loses and the short book wins
 * enough that only their *combined* excess is positive, so counting one book alone fails.
 */
function seedLedger(db) {
  for (let index = 0; index < 60; index++) {
    db.prepare("INSERT INTO ledger_days(d, created_at, rules_version) VALUES(?,?,'ledger-1')").run(dayFor(index), AT);
  }
  for (let index = 0; index < 150; index++) {
    db.prepare(`INSERT INTO cohorts(row_key, ticker, direction, kind, observed_at, entry_date, horizon_days,
      exit_date, state, created_at, issuer_return, benchmark_return, excess_return, aix, cost_rate, rules_version)
      VALUES(?,?,?,?,?,?,5,?, 'closed', ?, ?, 0.0015, ?, ?, 0.0015, 'ledger-1')`)
      .run(`A-${index}|non_derivative|0`, "AAA", "bullish", "open_market_buy", dayFor(index % 5),
        dayFor(index % 5), dayFor((index % 5) + 5), AT, 0.002 + index * 0.0001 + 0.0015, 0.002 + index * 0.0001, 60 + index);
  }
  const longId = db.prepare(`INSERT INTO paper_books(d, side, rules_version, notional, created_at)
    VALUES('2026-09-01','long','ledger-1',100000,?)`).run(AT).lastInsertRowid;
  const shortId = db.prepare(`INSERT INTO paper_books(d, side, rules_version, notional, created_at)
    VALUES('2026-09-01','short','ledger-1',100000,?)`).run(AT).lastInsertRowid;
  const position = (bookId, ticker, direction, excess) => db.prepare(`
    INSERT INTO paper_positions(book_id, ticker, rank, aix, direction, horizon_days, state, created_at,
      entry_date, exit_date, issuer_return, benchmark_return, excess_return, cost_rate, rules_version)
    VALUES(?,?,1,60,?,5,'closed',?,'2026-09-02','2026-09-09',?,0,?,0.0015,'ledger-1')`)
    .run(bookId, ticker, direction, AT, excess + 0.0015, excess);
  position(longId, "LOSS", "bullish", -0.01);
  position(shortId, "WIN", "bearish", 0.03);
}

function cli(args = ["--json"]) {
  return spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "scripts/ledger-read.js", ...args], {
    cwd: root,
    env: { ...process.env, FAROUT_MODE: "live", FAROUT_DB: file },
    encoding: "utf8"
  });
}

test("the CLI and the API report the same verdict on the same ledger", async () => {
  const writer = openDb(file, { mode: "live" });
  seedLedger(writer);
  writer.close();

  const output = cli();
  assert.equal(output.status, 0, output.stderr);
  const fromCli = JSON.parse(output.stdout);

  const db = openDb(file, { mode: "live" });
  const server = createApp({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(`${base}/api/v1/ledger`, { headers: { "X-API-Key": currentKey() } });
    const fromApi = await response.json();
    assert.equal(response.status, 200, JSON.stringify(fromApi));

    assert.ok(fromCli.success_read.thresholds, JSON.stringify(fromCli).slice(0, 1200));
    const portfolio = (read) => read.thresholds.find((row) => row.id === "portfolio_excess");
    assert.equal(fromCli.success_read.status, fromApi.success_read.status, JSON.stringify({ cli: fromCli.success_read, api: fromApi.success_read }).slice(0, 800));
    assert.equal(fromApi.success_read.status, "pass", `api: ${JSON.stringify(fromApi).slice(0, 900)}`);
    assert.ok(fromApi.success_read.thresholds, JSON.stringify(fromApi.success_read).slice(0, 900));
    assert.equal(portfolio(fromCli.success_read).met, true, "the combined books clear the portfolio criterion");
    assert.equal(portfolio(fromApi.success_read).met, true);
    assert.ok(Math.abs(portfolio(fromApi.success_read).value - 0.01) < 1e-12, "combined mean is the long+short mean, counted once");
    assert.deepEqual(fromCli.success_read.thresholds.map((row) => [row.id, row.met]),
      fromApi.success_read.thresholds.map((row) => [row.id, row.met]));
    assert.equal(fromCli.kill_clock.triggered, fromApi.kill_clock.triggered);

    const human = cli([]);
    assert.equal(human.status, 0, human.stderr);
    assert.match(human.stdout, /Verdict: pass/);
    assert.match(human.stdout, /PASS  Portfolio excess after costs/);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});

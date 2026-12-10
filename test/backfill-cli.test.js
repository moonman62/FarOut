import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openDb } from "../src/db.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const contact = fileURLToPath(new URL("./fixtures/contact.txt", import.meta.url));
const tag = () => randomBytes(4).toString("hex");
const fileFor = (name) => new URL(`../data/test-${name}-${tag()}.db`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

function run(dbFile, args = [], mode = "live") {
  return spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "scripts/backfill.js", ...args], {
    cwd: root,
    env: { ...process.env, FAROUT_MODE: mode, FAROUT_DB: dbFile, FAROUT_CONTACT_FILE: contact },
    encoding: "utf8"
  });
}

function cleanup(file) {
  for (const suffix of ["", "-wal", "-shm"]) {
    try { if (existsSync(`${file}${suffix}`)) unlinkSync(`${file}${suffix}`); } catch { /* brief Windows locks */ }
  }
}

test("the backfill CLI refuses the demo database with a live-desk hint", () => {
  const file = fileFor("backfill-demo");
  try {
    const out = run(file, ["--dry-run"], "demo");
    assert.equal(out.status, 1);
    assert.match(out.stderr, /live-desk job/);
    assert.match(out.stderr, /FAROUT_MODE/);
    assert.equal(existsSync(file), false, "the demo file is not opened");
  } finally {
    cleanup(file);
  }
});

test("the backfill CLI explains an empty universe", () => {
  const file = fileFor("backfill-empty");
  try {
    const out = run(file, ["--dry-run"]);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /universe is empty/);
    assert.match(out.stdout, /pnpm universe/);
    const db = openDb(file, { mode: "live" });
    const run_row = db.prepare("SELECT status, dry_run FROM backfill_runs").get();
    db.close();
    assert.equal(run_row.status, "skipped");
    assert.equal(run_row.dry_run, 1);
    assert.equal(dbFile(file), file);
  } finally {
    cleanup(file);
  }
});

test("the report command prints the role evidence and the operator biases without network", () => {
  const file = fileFor("backfill-report");
  try {
    const db = openDb(file, { mode: "live" });
    const at = "2026-12-10T22:00:00.000Z";
    db.prepare(`INSERT INTO calibration_evidence(role, horizon_days, n, hits, updated_at) VALUES('ceo', 20, 10, 7, ?)`).run(at);
    db.prepare(`INSERT INTO calibration_evidence(role, horizon_days, n, hits, updated_at) VALUES('director', 20, 2, 0, ?)`).run(at);
    db.prepare(`INSERT INTO backfill_runs(started_at, finished_at, status, window_from, window_to, issuers_done, issuers_total, evaluated, pending)
      VALUES(?, ?, 'ok', '2025-12-10T00:00:00.000Z', ?, 4, 4, 12, 1)`).run(at, at, at);
    db.close();

    const out = run(file, ["--report"]);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /ceo\s+0\.65\s+10\s+7\s+0\.7/);
    assert.match(out.stdout, /director\s+0\.5\s+2\s+0\s+0\s+.*no/);
    assert.match(out.stdout, /Survivorship/);
    assert.match(out.stdout, /Amendment bias/);
  } finally {
    cleanup(file);
  }
});

test("--months and --limit are validated and --help is free", () => {
  const file = fileFor("backfill-usage");
  try {
    assert.equal(run(file, ["--months=abc"]).status, 2);
    assert.equal(run(file, ["--limit=0"]).status, 2);
    const help = run(file, ["--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /Usage: pnpm backfill/);
  } finally {
    cleanup(file);
  }
});

function dbFile(file) { return file; }

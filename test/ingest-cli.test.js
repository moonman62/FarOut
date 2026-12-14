import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openDb } from "../src/db.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const contact = fileURLToPath(new URL("./fixtures/contact.txt", import.meta.url));
const tag = () => randomBytes(4).toString("hex");
const fileFor = (name) => new URL(`../data/test-${name}-${tag()}.db`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

function run(dbFile, args = []) {
  return spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "src/ingest.js", ...args], {
    cwd: root,
    env: { ...process.env, FAROUT_MODE: "live", FAROUT_DB: dbFile, FAROUT_CONTACT_FILE: contact },
    encoding: "utf8"
  });
}

function cleanup(file) {
  for (const suffix of ["", "-wal", "-shm"]) {
    try { if (existsSync(`${file}${suffix}`)) unlinkSync(`${file}${suffix}`); } catch { /* brief Windows locks */ }
  }
}

test("the CLI explains an empty universe instead of guessing CIKs", () => {
  const file = fileFor("ingest-cli-empty");
  try {
    const out = run(file, ["--dry-run"]);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /foundation ready/);
    assert.match(out.stdout, /pnpm universe/);

    const db = openDb(file, { mode: "live" });
    const row = db.prepare("SELECT * FROM ingest_runs").get();
    db.close();
    assert.equal(row.status, "skipped");
    assert.equal(row.dry_run, 1);
  } finally {
    cleanup(file);
  }
});

test("the CLI exits cheaply on a backdated weekend without a network call", () => {
  const file = fileFor("ingest-cli-weekend");
  try {
    const setup = openDb(file, { mode: "live" });
    const at = "2026-12-10T12:00:00.000Z";
    setup.prepare(`INSERT INTO universe(cik, ticker, name, exchange, source, added_at, refreshed_at)
      VALUES('0000278166','CVCO','Cavco','Nasdaq','committed',?,?)`).run(at, at);
    setup.close();

    const out = run(file, ["--date=2026-12-12"]);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /Weekend/);
    assert.match(out.stdout, /skipped/);

    const db = openDb(file, { mode: "live" });
    assert.equal(db.prepare("SELECT status FROM ingest_runs").get().status, "skipped");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM filings_inbox").get().n, 0);
    db.close();
  } finally {
    cleanup(file);
  }
});

test("--source names registered sources only", () => {
  const file = fileFor("ingest-cli-source");
  try {
    const out = run(file, ["--source=comex-notices,not-a-source", "--dry-run"]);
    assert.equal(out.status, 2);
    assert.match(out.stderr, /not-a-source/);
  } finally {
    cleanup(file);
  }
});

test("a named source is read even on a closed market and without a universe", () => {
  const file = fileFor("ingest-cli-scoped");
  try {
    const out = run(file, ["--source=comex-notices", "--date=2026-12-12", "--dry-run"]);
    assert.equal(out.status, 0, out.stderr);
    assert.doesNotMatch(out.stdout, /Weekend/);
    assert.match(out.stdout, /would fetch/);
    assert.match(out.stdout, /2026-12-11/);
  } finally {
    cleanup(file);
  }
});

test("--source repeats as well as commas", () => {
  const file = fileFor("ingest-cli-multi");
  try {
    const out = run(file, ["--source=comex-notices", "--source=comex-registrar", "--dry-run"]);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /COMEX-STOCKS/);
    assert.match(out.stdout, /COMEX-NOTICES/);
  } finally {
    cleanup(file);
  }
});

test("a malformed --date is a usage error", () => {
  const file = fileFor("ingest-cli-date");
  try {
    const out = run(file, ["--date=12/10/2026"]);
    assert.equal(out.status, 2);
    assert.match(out.stderr, /YYYY-MM-DD/);
  } finally {
    cleanup(file);
  }
});

test("the nightly log file gets a timestamped line and --quiet silences stdout", () => {
  const file = fileFor("ingest-cli-log");
  const logDir = mkdtempSync(join(tmpdir(), "farout-cli-log-"));
  const logFile = join(logDir, "ingest.log");
  try {
    const out = run(file, ["--dry-run", "--quiet", `--log-file=${logFile}`]);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stdout.trim(), "");
    const written = readFileSync(logFile, "utf8");
    assert.match(written, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /);
    assert.match(written, /foundation ready/);
  } finally {
    cleanup(file);
    rmSync(logDir, { recursive: true, force: true });
  }
});

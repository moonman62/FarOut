import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRotatingLog } from "../src/rotating-log.js";

const tempDir = () => mkdtempSync(join(tmpdir(), "farout-log-"));

test("a small log rotates before it grows past its budget and keeps the newest lines", () => {
  const dir = tempDir();
  const file = join(dir, "ingest.log");
  try {
    const log = createRotatingLog(file, { maxBytes: 220, keep: 3, now: () => new Date("2026-12-10T23:30:00.000Z") });
    for (let i = 1; i <= 12; i++) log.write(`run ${i} fetched nothing`);
    log.write("last line");
    log.close();

    const archives = readdirSync(dir).filter((name) => /^ingest\.log\.\d+$/.test(name)).sort();
    assert.deepEqual(archives, ["ingest.log.1", "ingest.log.2", "ingest.log.3"]);
    assert.ok(statSync(file).size <= 220, "the live file stays inside the budget");
    assert.match(readFileSync(file, "utf8"), /last line/);
    assert.match(readFileSync(join(dir, "ingest.log.1"), "utf8"), /^2026-12-10T23:30:00\.000Z /);
    assert.match(readFileSync(join(dir, "ingest.log.1"), "utf8"), /run 12/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an existing oversized log rotates on the first write instead of growing forever", () => {
  const dir = tempDir();
  const file = join(dir, "ingest.log");
  try {
    const log = createRotatingLog(file, { maxBytes: 40, keep: 2 });
    log.write("one long line that already fills the whole budget");
    log.close();
    log.write("next");
    log.close();

    assert.ok(existsSync(`${file}.1`));
    assert.match(readFileSync(file, "utf8"), /next/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the parent directory is created on demand", () => {
  const dir = tempDir();
  try {
    const log = createRotatingLog(join(dir, "nested", "deep", "ingest.log"), { maxBytes: 100, keep: 1 });
    log.write("hello");
    log.close();
    assert.match(readFileSync(join(dir, "nested", "deep", "ingest.log"), "utf8"), /hello/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

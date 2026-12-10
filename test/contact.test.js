import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeContact, readContact, requireContact, secUserAgent } from "../src/contact.js";
import { openDb } from "../src/db.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const tag = () => randomBytes(4).toString("hex");
const tempDir = () => mkdtempSync(join(tmpdir(), "farout-contact-"));
const inTemp = (dir, name) => join(dir, name);

function runContact(args, env = {}) {
  return spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "scripts/contact.js", ...args], {
    cwd: root,
    env: { ...process.env, ...env },
    encoding: "utf8"
  });
}

function runIngest(args, env = {}) {
  return spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "src/ingest.js", ...args], {
    cwd: root,
    env: { ...process.env, FAROUT_MODE: "live", ...env },
    encoding: "utf8"
  });
}

function cleanup(file) {
  for (const suffix of ["", "-wal", "-shm"]) {
    try { if (existsSync(`${file}${suffix}`)) rmSync(`${file}${suffix}`); } catch { /* brief Windows locks */ }
  }
}

test("a contact is trimmed to one line and must look like an address", () => {
  assert.equal(normalizeContact("  desk@example.com \r\n"), "desk@example.com");
  assert.equal(normalizeContact('"desk@example.com"'), "desk@example.com");
  assert.equal(normalizeContact("desk-at-example.com"), null);
  assert.equal(normalizeContact(""), null);
  assert.equal(normalizeContact(null), null);
  assert.equal(normalizeContact(`${"a".repeat(130)}@example.com`), null);
});

test("the user-agent is the one declared shape around the contact", () => {
  assert.equal(secUserAgent("desk@example.com"), "FarOut/0.2 (personal desk; desk@example.com)");
});

test("an unset contact refuses with the one command that fixes it", () => {
  const dir = tempDir();
  try {
    assert.equal(readContact({ file: inTemp(dir, "missing.txt") }), null);
    assert.throws(
      () => requireContact({ file: inTemp(dir, "missing.txt") }),
      (err) => /SEC contact is not set/.test(err.message) && /pnpm contact --email/.test(err.message) && err.code === "contact_unset"
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an existing but unusable contact file refuses with the same hint", () => {
  const dir = tempDir();
  const file = inTemp(dir, "contact.txt");
  try {
    writeFileSync(file, "not an address\n");
    assert.throws(() => requireContact({ file }), /pnpm contact --email/);
    writeFileSync(file, "desk@example.com\n");
    assert.equal(requireContact({ file }), "desk@example.com");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pnpm contact writes the one setting and reports it", () => {
  const dir = tempDir();
  const file = inTemp(dir, "contact.txt");
  try {
    const written = runContact(["--email=desk@example.com"], { FAROUT_CONTACT_FILE: file });
    assert.equal(written.status, 0, written.stderr);
    assert.equal(readFileSync(file, "utf8").trim(), "desk@example.com");
    assert.match(written.stdout, /FarOut\/0\.2 \(personal desk; desk@example\.com\)/);

    const shown = runContact([], { FAROUT_CONTACT_FILE: file });
    assert.equal(shown.status, 0);
    assert.match(shown.stdout, /desk@example\.com/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pnpm contact rejects a malformed address and leaves the setting untouched", () => {
  const dir = tempDir();
  const file = inTemp(dir, "contact.txt");
  try {
    const out = runContact(["--email=desk-at-example.com"], { FAROUT_CONTACT_FILE: file });
    assert.equal(out.status, 2);
    assert.match(out.stderr, /not an address/);
    assert.equal(existsSync(file), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the live ingest refuses to start while the contact is unset", () => {
  const dir = tempDir();
  const dbFile = inTemp(dir, "live.db");
  try {
    const out = runIngest(["--dry-run"], { FAROUT_DB: dbFile, FAROUT_CONTACT_FILE: inTemp(dir, "missing.txt") });
    assert.equal(out.status, 2);
    assert.match(out.stderr, /SEC contact is not set/);
    assert.match(out.stderr, /pnpm contact/);
    assert.equal(existsSync(dbFile), false, "the guard runs before the database is opened");

    const db = openDb(dbFile, { mode: "live" });
    db.close();
    cleanup(dbFile);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a set contact lets the live ingest reach the universe check", () => {
  const dir = tempDir();
  const dbFile = inTemp(dir, "live.db");
  const contactFile = inTemp(dir, "contact.txt");
  try {
    writeFileSync(contactFile, "desk@example.com\n");
    const out = runIngest(["--dry-run"], { FAROUT_DB: dbFile, FAROUT_CONTACT_FILE: contactFile });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /foundation ready/);
    const db = openDb(dbFile, { mode: "live" });
    assert.equal(db.prepare("SELECT COUNT(*) n FROM ingest_runs").get().n, 1);
    db.close();
  } finally {
    cleanup(dbFile);
    rmSync(dir, { recursive: true, force: true });
  }
});

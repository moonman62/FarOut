// The checker is the guardrail for SQL living outside repo.js and for encoding noise. Prove the SQL
// rule fires, and that a named exemption does not.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PROBE = fileURLToPath(new URL("../scripts/tmp-sql-probe.js", import.meta.url));
const IMPORT_PROBE = fileURLToPath(new URL("../scripts/tmp-import-probe.js", import.meta.url));

const check = (...paths) => spawnSync(process.execPath, ["scripts/check-syntax.js", ...paths], { cwd: ROOT, encoding: "utf8" });


test("a script running its own SQL fails the checker", () => {
  assert.equal(existsSync(PROBE), false, "no stale probe file");
  try {
    writeFileSync(PROBE, "export const n = (db) => db.prepare(\"SELECT 1 AS n\").get().n;\n");
    const out = check("scripts/tmp-sql-probe.js");
    assert.equal(out.status, 1);
    assert.match(out.stderr, /tmp-sql-probe\.js runs db\.prepare/);
  } finally {
    if (existsSync(PROBE)) unlinkSync(PROBE);
  }
});

test("a named import that no longer exists fails the checker", () => {
  try {
    writeFileSync(IMPORT_PROBE, "import { definitelyNotExported } from \"../src/cohort.js\";\nexport const n = definitelyNotExported;\n");
    const out = check("scripts/tmp-import-probe.js");
    assert.equal(out.status, 1);
    assert.match(out.stderr, /definitelyNotExported/);
  } finally {
    if (existsSync(IMPORT_PROBE)) unlinkSync(IMPORT_PROBE);
  }
});

test("the seeder and the e2e inspector are exempt, and the repo passes the rest of the checks", () => {
  for (const path of ["scripts/seed.js", "scripts/e2e-inspect.js", "src/repo.js"]) {
    const out = check(path);
    assert.equal(out.status, 0, `${path}: ${out.stderr}`);
  }
});

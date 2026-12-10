import { test } from "node:test";
import assert from "node:assert/strict";
import { modeFromEnv, dbPathFor } from "../src/config.js";

test("source mode defaults to demo, accepts live explicitly, and rejects typos", () => {
  assert.equal(modeFromEnv(undefined), "demo");
  assert.equal(modeFromEnv(""), "demo");
  assert.equal(modeFromEnv("demo"), "demo");
  assert.equal(modeFromEnv("live"), "live");
  assert.equal(modeFromEnv(" LIVE "), "live");
  assert.throws(() => modeFromEnv("production"), /FAROUT_MODE/);
});

test("each mode has its own database and an explicit path wins", () => {
  assert.match(dbPathFor("demo", ""), /farout\.db$/);
  assert.match(dbPathFor("live", ""), /live\.db$/);
  assert.notEqual(dbPathFor("demo", ""), dbPathFor("live", ""));
  assert.equal(dbPathFor("live", "/tmp/custom.db"), "/tmp/custom.db");
});

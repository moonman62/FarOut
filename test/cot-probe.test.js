// The probe reads the archive and prints what the lens would see, without a database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { probeCot } from "../scripts/cot-probe.js";

const ZIP = readFileSync(fileURLToPath(new URL("./fixtures/cot/f_year.zip", import.meta.url)));

test("the probe prints each tracked market and never writes", async () => {
  const lines = [];
  const result = await probeCot({ log: (line) => lines.push(line), fetchImpl: async () => ({ bytes: ZIP, url: "u" }) });
  assert.equal(result.ok, true);
  const output = lines.join("\n");
  for (const root of ["GC", "SI", "HG"]) {
    assert.match(output, new RegExp(`${root} .*(GOLD|SILVER|COPPER)`));
  }
  assert.match(output, /open interest \d+/);
  assert.match(output, /baseline held, 2 weeks/, "the rows before the latest are the history");
  assert.match(output, /nothing fires \(2 held\)/, "both legs are held under the floor");
  assert.match(output, /weeks in archive 3/);
  assert.match(output, /producers and merchants/);
});

test("a rejected archive says so", async () => {
  const lines = [];
  const result = await probeCot({ log: (line) => lines.push(line), fetchImpl: async () => ({ bytes: Buffer.from("junk"), url: "u" }) });
  assert.equal(result.ok, false);
  assert.match(lines.join("\n"), /rejected/);
});

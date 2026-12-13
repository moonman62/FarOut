// Read-only FINRA probe: derive the official cycle, POST the async bulk request, follow it to the
// signed result, validate and hash the bytes. No database and no raw file; the only server-side
// effect is FINRA's own async job.
//
//   pnpm finra:probe                    the latest published cycle
//   pnpm finra:probe --settlement=...   one official settlement date
//   pnpm finra:probe --limit=5          a smaller sample
//
// `probeFinra` is exported so the suite can drive it with a fake transport and a fixture. The CLI
// parsing and the transport are the only live edges.

import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { createFinraTransport } from "../src/finra.js";
import { cyclesForYear, publicationDateFor, validateCycleResult } from "../src/finra.js";
import { etDate } from "../src/market-calendar.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function latestPublished(day) {
  const year = Number(day.slice(0, 4));
  const due = [year - 1, year].flatMap((y) => cyclesForYear(y)).filter((cycle) => cycle.publication_date <= day);
  return due.at(-1) ?? null;
}

/**
 * Check one cycle without writing anything. Returns `{ ok }` plus the typed reason, and logs the
 * same report a human reads on the command line.
 */
export async function probeFinra({
  settlement = null,
  limit = 5,
  now = new Date(),
  transport = createFinraTransport(),
  log = console.log
} = {}) {
  const today = etDate(now);
  let cycle = null;
  if (settlement) {
    const year = Number(settlement.slice(0, 4));
    const official = cyclesForYear(year).find((entry) => entry.settlement_date === settlement);
    if (!official) {
      const message = `${settlement} is not an official settlement date (the 15th or last business day).`;
      log(message);
      return { ok: false, message };
    }
    cycle = { settlement_date: settlement, publication_date: publicationDateFor(settlement) };
  } else {
    cycle = latestPublished(today);
  }

  if (!cycle) {
    const message = "No published FINRA cycle is due yet.";
    log(message);
    return { ok: false, message };
  }

  log(`cycle: settlement ${cycle.settlement_date}, official publication ${cycle.publication_date}`);
  try {
    const result = await transport.shortInterest({ settlementDate: cycle.settlement_date, limit });
    const rows = validateCycleResult(result.bytes, cycle);
    const sha = createHash("sha256").update(result.bytes).digest("hex");
    log(`result ok: ${result.name ?? "signed file"}, ${result.bytes.length} bytes, ${rows} row(s)`);
    log(`sha256: ${sha}`);
    log(`sample: ${result.bytes.toString("utf8").slice(0, 240).replace(/\s+/g, " ")}`);
    return { ok: true, rows, sha };
  } catch (err) {
    log(`finra probe failed: ${err.message}`);
    return { ok: false, message: err.message };
  }
}

const invokedDirectly = process.argv[1]
  && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invokedDirectly) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: { settlement: { type: "string" }, limit: { type: "string" } },
    allowPositionals: false
  });
  const limit = Number.parseInt(values.limit ?? "", 10) || 5;
  if (values.settlement && !DAY.test(values.settlement)) {
    console.error(`--settlement needs YYYY-MM-DD, got "${values.settlement}".`);
    process.exit(2);
  }
  const result = await probeFinra({ settlement: values.settlement ?? null, limit });
  if (!result.ok) process.exitCode = 1;
}

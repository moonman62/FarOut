// Read-only FINRA probe: derive the official cycle, POST the async bulk request, follow it to the
// signed result, validate and hash the bytes. No database and no raw file; the only server-side
// effect is FINRA's own async job.
//
//   pnpm finra:probe                    the latest published cycle
//   pnpm finra:probe --settlement=...   one official settlement date
//   pnpm finra:probe --limit=5          a smaller sample

import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { createFinraTransport } from "../src/finra.js";
import { cyclesForYear, publicationDateFor, validateCycleResult } from "../src/finra.js";
import { etDate } from "../src/market-calendar.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const today = etDate(new Date());

function latestPublished(day) {
  const year = Number(day.slice(0, 4));
  const due = [year - 1, year].flatMap((y) => cyclesForYear(y)).filter((cycle) => cycle.publication_date <= day);
  return due.at(-1) ?? null;
}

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
if (values.settlement) {
  const year = Number(values.settlement.slice(0, 4));
  const official = cyclesForYear(year).find((entry) => entry.settlement_date === values.settlement);
  if (!official) {
    console.error(`${values.settlement} is not an official settlement date (the 15th or last business day).`);
    process.exit(2);
  }
}
const cycle = values.settlement
  ? {
    settlement_date: values.settlement,
    publication_date: publicationDateFor(values.settlement)
  }
  : latestPublished(today);

if (!cycle) {
  console.error("No published FINRA cycle is due yet.");
  process.exitCode = 1;
} else {
  console.log(`cycle: settlement ${cycle.settlement_date}, official publication ${cycle.publication_date}`);
  try {
    const transport = createFinraTransport();
    const result = await transport.shortInterest({ settlementDate: cycle.settlement_date, limit });
    const rows = validateCycleResult(result.bytes, cycle);
    const sha = createHash("sha256").update(result.bytes).digest("hex");
    console.log(`result ok: ${result.name ?? "signed file"}, ${result.bytes.length} bytes, ${rows} row(s)`);
    console.log(`sha256: ${sha}`);
    console.log(`sample: ${result.bytes.toString("utf8").slice(0, 240).replace(/\s+/g, " ")}`);
  } catch (err) {
    console.error(`finra probe failed: ${err.message}`);
    process.exitCode = 1;
  }
}

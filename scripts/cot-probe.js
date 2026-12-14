// Read-only COT probe: fetch the current year's archive, parse it, and print what the cohort lens sees
// for each tracked market — open interest, each category's net and share, the percentile line, and
// whether each kind would fire. No database and no raw file.
//
//   pnpm cot:probe [--weeks N]
//
// Without a database the percentile line cannot be computed from stored history, so the probe reports
// the line the *archive itself* implies over the weeks it holds. That is the honest read-only answer and
// it is close to what a stored desk would say.

import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import {
  COI_MIN_BASE, COI_SURGE_RATIO, COI_SURGE_WEEKS, COT_MIN_OBSERVATIONS, COT_PERCENTILE, COT_MARKETS
} from "../src/config.js";
import { fetch as fetchArchive } from "../src/sources/cftc-cot.js";
import { parseDisagg } from "../src/cot.js";
import { netShare, percentile } from "../src/cohort.js";
import { classifyCohort, moneyLong, swapShort } from "../src/cohort-signals.js";
import { readZipEntry } from "../src/zip.js";

const label = (root) => COT_MARKETS[root] ?? root;

export async function probeCot({ weeks = 4, years = 2, log = console.log, fetchImpl = fetchArchive } = {}) {
  // A single year cannot reach the floor, so the baseline window walks back as far as asked.
  const rows = [];
  const seen = new Set();
  for (let back = years - 1; back >= 0; back--) {
    const year = String(new Date().getUTCFullYear() - back);
    const artifact = await fetchImpl({}, { external_id: `${year}-01-01` });
    let text;
    try {
      text = readZipEntry(artifact.bytes, ".txt").bytes.toString("utf8");
    } catch (err) {
      log(`archive ${year} rejected: malformed_archive — ${err.message}`);
      return { ok: false };
    }
    const parsed = parseDisagg(text, { latestFor: () => null });
    if (!parsed.ok) {
      log(`archive ${year} rejected: ${parsed.rejection.code} — ${parsed.rejection.message}`);
      return { ok: false };
    }
    for (const row of parsed.document.rows) {
      const key = `${row.root}|${row.report_date}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(row);
    }
  }
  rows.sort((a, b) => a.report_date.localeCompare(b.report_date));

  const dates = [...new Set(rows.map((row) => row.report_date))].sort();
  const recent = new Set(dates.slice(-weeks));
  let fired = 0;

  for (const root of Object.keys(COT_MARKETS)) {
    const mine = rows.filter((row) => row.root === root);
    const latest = mine.at(-1);
    if (!latest) { log(`${root}: no row in the archive`); continue; }
    const history = mine.slice(0, -1);
    // The probe asks the production classifier, so it can never disagree with the nightly.
    const priorOi = mine[mine.length - 1 - COI_SURGE_WEEKS] ?? null;
    const { facts, held } = classifyCohort({
      row: latest,
      histories: {
        swap: history.filter((row) => row.categories.swap),
        m_money: history.filter((row) => row.categories.m_money)
      },
      priorOi: priorOi ? { oi: priorOi.oi } : null
    });

    const swap = history.map((row) => swapShort(row.categories.swap, row.oi)).filter((v) => v != null);
    const money = history.map((row) => moneyLong(row.categories.m_money, row.oi)).filter((v) => v != null);
    const nowSwap = swapShort(latest.categories.swap, latest.oi);
    const nowMoney = moneyLong(latest.categories.m_money, latest.oi);
    const swapBaseline = swap.length >= COT_MIN_OBSERVATIONS ? percentile(swap, COT_PERCENTILE) : null;
    const moneyBaseline = money.length >= COT_MIN_OBSERVATIONS ? percentile(money, COT_PERCENTILE) : null;
    const prior = mine[mine.length - 1 - COI_SURGE_WEEKS];
    const surge = prior && latest.oi >= COI_MIN_BASE ? (latest.oi - prior.oi) / prior.oi : null;

    log(`${root} ${label(root)}`);
    log(`  as of ${latest.report_date}, open interest ${latest.oi} ${latest.units ?? ""}`);
    log(`  swap dealers ${nowSwap?.toFixed(1)}% net short (baseline ${swapBaseline?.toFixed(1) ?? "held"}, ${swap.length} weeks)`);
    log(`  managed money ${nowMoney?.toFixed(1)}% net long (baseline ${moneyBaseline?.toFixed(1) ?? "held"}, ${money.length} weeks)`);
    const producer = latest.categories.prod_merc;
    const producerShare = producer ? netShare(producer.long, producer.short, latest.oi) : null;
    log(`  producers and merchants ${producerShare?.toFixed(1) ?? "n/a"}% net long`);
    log(`  surge ${surge == null ? "n/a" : `${(surge * 100).toFixed(1)}%`} against ${COI_SURGE_WEEKS} weeks back`);
    fired += facts.length;
    const wouldFire = facts.map((fact) => fact.kind);
    log(`  ${recent.has(latest.report_date) ? "" : "(stale) "}${wouldFire.length ? `would fire: ${wouldFire.join(", ")}` : `nothing fires${held ? ` (${held} held)` : ""}`}`);
  }

  log(`weeks in archive ${dates.length}, newest ${dates.at(-1)}; ${fired} kind(s) would fire`);
  return { ok: true, fired, weeks: dates.length };
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invokedDirectly) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: { weeks: { type: "string" }, years: { type: "string" } },
    allowPositionals: false
  });
  const weeks = Number.parseInt(values.weeks ?? "", 10) || 4;
  const years = Number.parseInt(values.years ?? "", 10) || 2;
  try {
    const result = await probeCot({ weeks, years });
    if (!result.ok) process.exitCode = 1;
  } catch (err) {
    console.error(`cot probe failed: ${err.message}`);
    process.exitCode = 1;
  }
}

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
import { COI_MIN_BASE, COI_SURGE_WEEKS, COT_MIN_OBSERVATIONS, COT_PERCENTILE, COT_MARKETS } from "../src/config.js";
import { fetch as fetchArchive } from "../src/sources/cftc-cot.js";
import { parseDisagg } from "../src/cot.js";
import { netShare, percentile } from "../src/cohort.js";
import { readZipEntry } from "../src/zip.js";

const label = (root) => COT_MARKETS[root] ?? root;

export async function probeCot({ weeks = 4, log = console.log, fetchImpl = fetchArchive } = {}) {
  const year = String(new Date().getUTCFullYear());
  const artifact = await fetchImpl({}, { external_id: `${year}-01-01` });
  let text;
  try {
    text = readZipEntry(artifact.bytes, ".txt").bytes.toString("utf8");
  } catch (err) {
    log(`archive rejected: malformed_archive — ${err.message}`);
    return { ok: false };
  }
  const parsed = parseDisagg(text, { latestFor: () => null });
  if (!parsed.ok) {
    log(`archive rejected: ${parsed.rejection.code} — ${parsed.rejection.message}`);
    return { ok: false };
  }

  const rows = parsed.document.rows;
  const dates = [...new Set(rows.map((row) => row.report_date))].sort();
  const recent = new Set(dates.slice(-weeks));
  let fired = 0;

  for (const root of Object.keys(COT_MARKETS)) {
    const mine = rows.filter((row) => row.root === root);
    const latest = mine.at(-1);
    if (!latest) { log(`${root}: no row in the archive`); continue; }
    const share = (row, category, short) => {
      const book = row.categories[category];
      const value = netShare(book?.long, book?.short, row.oi);
      return value == null ? null : (short ? -value : value);
    };
    const swap = mine.map((row) => share(row, "swap", true)).filter((v) => v != null);
    const money = mine.map((row) => share(row, "m_money", false)).filter((v) => v != null);
    const nowSwap = share(latest, "swap", true);
    const nowMoney = share(latest, "m_money", false);
    const swapLine = swap.length >= COT_MIN_OBSERVATIONS ? percentile(swap, COT_PERCENTILE) : null;
    const moneyLine = money.length >= COT_MIN_OBSERVATIONS ? percentile(money, COT_PERCENTILE) : null;
    const index = mine.length - 1;
    const prior = mine[index - COI_SURGE_WEEKS];
    const surge = prior && latest.oi >= COI_MIN_BASE ? (latest.oi - prior.oi) / prior.oi : null;

    log(`${root} ${label(root)}`);
    log(`  as of ${latest.report_date}, open interest ${latest.oi} ${latest.units ?? ""}`);
    log(`  swap dealers ${nowSwap?.toFixed(1)}% net short (line ${swapLine?.toFixed(1) ?? "held"}, ${swap.length} weeks)`);
    log(`  managed money ${nowMoney?.toFixed(1)}% net long (line ${moneyLine?.toFixed(1) ?? "held"}, ${money.length} weeks)`);
    log(`  surge ${surge == null ? "n/a" : `${(surge * 100).toFixed(1)}%`} against ${COI_SURGE_WEEKS} weeks back`);
    const wouldFire = [];
    if (swapLine != null && nowSwap != null && nowSwap >= swapLine) wouldFire.push("dealer_net_short_extreme");
    if (moneyLine != null && nowMoney != null && nowMoney >= moneyLine) wouldFire.push("managed_money_net_long_extreme");
    if (surge != null && surge >= 0.25) wouldFire.push("open_interest_surge");
    fired += wouldFire.length;
    log(`  ${recent.has(latest.report_date) ? "" : "(stale) "}${wouldFire.length ? `would fire: ${wouldFire.join(", ")}` : "nothing fires"}`);
  }

  log(`weeks in archive ${dates.length}, newest ${dates.at(-1)}; ${fired} kind(s) would fire`);
  return { ok: true, fired, weeks: dates.length };
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invokedDirectly) {
  const { values } = parseArgs({ args: process.argv.slice(2), options: { weeks: { type: "string" } }, allowPositionals: false });
  const weeks = Number.parseInt(values.weeks ?? "", 10) || 4;
  try {
    const result = await probeCot({ weeks });
    if (!result.ok) process.exitCode = 1;
  } catch (err) {
    console.error(`cot probe failed: ${err.message}`);
    process.exitCode = 1;
  }
}

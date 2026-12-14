// The COMEX daily delivery notice report, as text items. One section per contract: exchange,
// contract name, settlement, intent date and a firm-by-firm ISSUED/STOPPED table closing in TOTAL and
// MONTH TO DATE. Only the two totals belong in the series; the firm rows stay in the raw document.
//
// Geometry, not line breaks: pdfjs gives one item per run with an x/y, so a row is a y group and a
// column is an x bound. The labels are the exchange's own and stable.
//
// A contact we do not track (palladium, aluminium) is returned in `untracked` rather than dropped, and
// a section without a contract or a total fails the whole document: a half-read day is worse than a
// retry.

import { codeForMonthName } from "./contracts.js";
import { metalRootForReport } from "./metals.js";
import { usDate } from "./dates.js";

const ROOT_BY_PRODUCT = [
  [/\bGOLD\b/, "GC"],
  [/\bSILVER\b/, "SI"],
  [/\bCOPPER\b/, "HG"]
];

const rejection = (code, message) => ({ ok: false, rejection: { code, message } });

/** y groups, top of page first, each group's items left to right. */
function rowsOf(page) {
  const groups = new Map();
  for (const item of page.items ?? []) {
    const key = item.y.toFixed(1);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.entries()]
    .sort((a, b) => Number(b[0]) - Number(a[0]))
    .map(([, items]) => items.sort((a, b) => a.x - b.x));
}

const text = (group) => group.map((item) => item.text).join(" ").replace(/\s+/g, " ").trim();
const after = (group, label) => text(group).slice(label.length).trim();
const tagged = (group, label) => text(group).startsWith(label);

/** The ISSUED/STOPPED pair of a TOTAL row, by column bound. */
function pairOf(group) {
  let issued = 0;
  let stopped = 0;
  for (const item of group) {
    const value = Number(String(item.text).replace(/,/g, ""));
    if (!Number.isFinite(value)) continue;
    if (item.x >= 375) stopped = value;
    else issued = value;
  }
  return { issued, stopped };
}

/** A MONTH TO DATE row prints one running figure, not a pair. */
function monthToDateOf(group) {
  for (const item of group) {
    const value = Number(String(item.text).replace(/,/g, ""));
    if (Number.isFinite(value)) return value;
  }
  return null;
}

function productOf(contractText) {
  const upper = contractText.toUpperCase();
  for (const [pattern, root] of ROOT_BY_PRODUCT) if (pattern.test(upper)) return root;
  return null;
}

/** `DECEMBER 2026 COMEX 100 GOLD FUTURES` → `{ root: "GC", month: "Z26" }`, or a null root.
 * A micro contract is its own lot size, so it is untracked rather than summed into the metal. */
export function sectionKey(contractText) {
  const words = String(contractText).toUpperCase().split(/\s+/);
  const code = codeForMonthName(words[0]);
  const year = /^\d{4}$/.test(words[1] ?? "") ? words[1].slice(2) : null;
  if (/\bMICRO\b/.test(words.join(" "))) return { root: null, month: null };
  return { root: productOf(contractText), month: code && year ? `${code}${year}` : null };
}

/**
 * Parse extracted pages. Returns the day, its sections and the untracked products; a section without
 * a key or a total rejects the document with the section named.
 */
export function parseNoticePages(pages) {
  const all = (pages ?? []).flatMap((page) => rowsOf(page));

  const businessRow = all.find((group) => tagged(group, "BUSINESS"));
  const businessDate = usDate(businessRow ? after(businessRow, "BUSINESS DATE:") : null);
  if (!businessDate) return rejection("no_business_date", "The report carries no business date.");

  const sections = [];
  const untracked = [];
  for (const [index, group] of all.entries()) {
    if (!tagged(group, "CONTRACT:")) continue;
    const label = after(group, "CONTRACT:");
    const { root, month } = sectionKey(label);
    // The section's own rows follow it: settlement, intent, then the totals.
    let total = null;
    let monthToDate = null;
    let deliveryDate = null;
    let settlement = null;
    for (const next of all.slice(index + 1)) {
      if (tagged(next, "CONTRACT:")) break;
      if (tagged(next, "TOTAL:")) total = pairOf(next);
      else if (tagged(next, "MONTH TO DATE:")) monthToDate = monthToDateOf(next);
      else if (tagged(next, "INTENT")) {
        const dates = String(text(next)).match(/\d{2}\/\d{2}\/\d{4}/g) ?? [];
        deliveryDate = usDate(dates[1] ?? null);
      } else if (tagged(next, "SETTLEMENT:")) settlement = Number(String(after(next, "SETTLEMENT:")).split(" ")[0].replace(/,/g, ""));
    }
    if (!total) return rejection("section_without_total", `The section "${label}" carries no total row.`);
    if (!root || !month) {
      untracked.push({ contract: label, issued: total.issued, stopped: total.stopped });
      continue;
    }
    sections.push({
      contract: `${root}${month}`,
      root,
      month,
      product: label,
      settlement: Number.isFinite(settlement) ? settlement : null,
      intent_date: businessDate,
      delivery_date: deliveryDate,
      notices: total.issued,
      stopped: total.stopped,
      month_to_date: monthToDate ?? null
    });
  }
  // A published day with no deliveries is a real fact, not a malformed report.
  if (!sections.length && !untracked.length) {
    return { ok: true, document: { empty: true, business_date: businessDate, rows: [], untracked: [] } };
  }
  return { ok: true, document: { business_date: businessDate, rows: sections, untracked } };
}

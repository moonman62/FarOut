// The paper ledger page: the pre-registered scoreboard, its verdict and the evidence behind it.
// Demo mode has no ledger, so the page gates on the database's mode rather than the route.

import { api } from "../api.js";
import {
  el, mount, empty, fmt, label, figure, bar, dataTable, detailBlock, skeletonRows
} from "../ui.js";

const HEALTH = {
  ok: { text: "ok", tone: "up" },
  throttled: { text: "throttled", tone: "negative" },
  partial: { text: "degraded", tone: "negative" },
  failed: { text: "failed", tone: "negative" },
  running: { text: "running", tone: "" },
  stale: { text: "stale run", tone: "negative" },
  skipped: { text: "skipped", tone: "" },
  never: { text: "never run", tone: "" }
};

const LABELS = { open: "open", closed: "closed", unpriced: "unpriced", superseded: "superseded" };

function pct(value, digits = 2) {
  return value == null ? "—" : fmt.pct(value, digits);
}

function stateText(value) {
  return el("span", { class: "tier" }, LABELS[value] ?? value);
}

function toneText(text, tone) {
  return el("span", { class: tone ?? "" }, text);
}

function ledgerLine(summary) {
  return el("div", { class: "ledger-meta" },
    el("span", {}, "Forward paper ledger"),
    summary.rules_version ? el("span", {}, "rules_version ", summary.rules_version) : null,
    el("span", {}, "Paper · equal weight"),
    summary.as_of ? el("span", {}, "as of ", fmt.stamp(summary.as_of)) : null,
    summary.thin_sample == null ? null : el("span", {}, "thin floor n=", String(summary.thin_sample)));
}

function demoPage() {
  return el("div", {},
    el("div", { class: "ledger-meta" },
      el("span", {}, "Forward paper ledger"),
      el("span", {}, "Paper · equal weight"),
      el("span", {}, "demo")),
    empty("Demo mode has no ledger",
      "The demo desk carries authored signals only. The forward ledger exists on the live desk, where real Form 4 filings open paper cohorts after the first ingest night.",
      el("a", { class: "act", href: "#/how-it-works" }, "Read the live method")));
}

function healthStrip(status) {
  const health = HEALTH[status.health] ?? HEALTH.never;
  const lastRun = status.last_run;
  const lastSuccess = status.last_success;

  return el("section", { class: "ledger-strip", dataset: { health: status.health }, "aria-label": "Ingest health" },
    el("div", { class: "strip-head" },
      label("Ingest health"),
      toneText(health.text, health.tone)),
    el("dl", { class: "figures small" },
      figure("last run", lastRun ? `${fmt.stamp(lastRun.started_at)} · ${lastRun.status}` : "never"),
      figure("last success", lastSuccess ? fmt.stamp(lastSuccess.started_at) : "none"),
      figure("rejects (latest run)", String(lastRun?.rejects ?? 0)),
      figure("live signals", String(status.counts.live_signals))),
    status.errors?.length
      ? el("div", { class: "strip-errors" },
        el("b", { class: "sub" }, "Current errors"),
        ...status.errors.map((error) => el("p", { class: "sub negative" },
          `${error.status} · ${error.started_at} · ${error.error}`)))
      : null,
    el("p", { class: "sub" },
      "A ledger failure makes the night degraded, never a success. ",
      el("a", { href: "#/filings" }, "Open the filings inbox")));
}

function verdict(read) {
  if (!read.ready) return toneText("pending read", "");
  return read.status === "pass" ? toneText("pass", "up") : toneText("miss", "negative");
}

function thresholdValue(row) {
  if (row.value == null) return "—";
  if (row.unit === "count") return String(row.value);
  if (row.id === "ic") return row.value.toFixed(2);
  return pct(row.value);
}

function thresholdTable(read) {
  return dataTable("Success thresholds", [
    { label: "threshold" },
    { label: "target" },
    { label: "value", class: "num" },
    { label: "n", class: "num" },
    { label: "progress" },
    { label: "state" }
  ], read.thresholds.map((row) => {
    const target = row.unit === "count"
      ? `≥ ${row.target}`
      : row.id === "ic" ? `≥ ${row.target.toFixed(2)}` : `> ${(row.target * 100).toFixed(0)}%`;
    return {
      className: "threshold-row",
      cells: [
        el("div", {}, row.label, row.thin ? el("div", {}, el("span", { class: "thin-label" }, "thin sample")) : null),
        target,
        el("span", { class: row.met ? "up" : "" }, thresholdValue(row)),
        String(row.n),
        bar(row.progress, { met: row.met }),
        toneText(row.met ? "met" : "tracking", row.met ? "up" : "")
      ]
    };
  }));
}

function successRead(read) {
  const day = Math.min(read.elapsed_days, read.window_days);
  return el("section", { "aria-label": "Success read" },
    label("Success read"),
    el("dl", { class: "figures" },
      figure("verdict", verdict(read)),
      figure("day", `${day}/${read.window_days}`),
      figure("tracking", `${read.met_count}/${read.threshold_count}`),
      figure("remaining", String(read.remaining_days))),
    thresholdTable(read));
}

function killClock(clock) {
  return el("section", { "aria-label": "Kill clock" },
    label("Kill clock"),
    el("dl", { class: "figures" },
      figure("status", toneText(clock.triggered ? "kill reached, no pass" : clock.reached ? "kill day reached" : "running",
        clock.triggered ? "negative" : clock.reached ? "negative" : "")),
      figure("day", `${clock.elapsed_days}/${clock.limit_days}`),
      figure("remaining", String(clock.days_remaining))),
    el("div", { class: "kill-bar", "aria-hidden": "true" },
      el("i", { style: { width: `${Math.round((clock.elapsed_days / clock.limit_days) * 100)}%` } })),
    clock.started_on ? el("p", { class: "sub" }, "Clock started ", fmt.dateFull(clock.started_on), ".") : null);
}

function metrics(metricsData) {
  const five = metricsData.cohorts[5];
  return el("section", { "aria-label": "Information coefficient and drawdown" },
    label("IC and drawdown"),
    el("dl", { class: "figures" },
      figure("information coefficient (5-day)",
        five.ic == null ? "—" : five.ic.toFixed(2),
        el("span", { class: "sub" }, "n=", String(five.ic_n)),
        five.ic_thin ? el("div", {}, el("span", { class: "thin-label" }, "thin sample")) : null),
      figure("long drawdown", pct(metricsData.books.long.drawdown),
        el("span", { class: "sub" }, "n=", String(metricsData.books.long.days), " days"),
        metricsData.books.long.drawdown_thin ? el("div", {}, el("span", { class: "thin-label" }, "thin sample")) : null),
      figure("short drawdown", pct(metricsData.books.short.drawdown),
        el("span", { class: "sub" }, "n=", String(metricsData.books.short.days), " days"),
        metricsData.books.short.drawdown_thin ? el("div", {}, el("span", { class: "thin-label" }, "thin sample")) : null)));
}

function positionsTable(book) {
  return dataTable("Book positions", [
    { label: "rank" },
    { label: "ticker" },
    { label: "state" },
    { label: "AIX", class: "num" },
    { label: "entry" },
    { label: "exit" },
    { label: "days", class: "num" },
    { label: "excess", class: "num" },
    { label: "correction" }
  ], book.positions.map((position) => ({
    cells: [
      el("span", { class: "rank" }, `#${position.rank}`),
      el("a", { class: "tick", href: `#/company/${encodeURIComponent(position.ticker)}` }, position.ticker),
      stateText(position.label),
      String(position.aix),
      position.entry_date ? `${position.entry_date}${position.entry_close == null ? "" : ` at ${fmt.price(position.entry_close)}`}${position.unpriced_reason ? ` · ${position.unpriced_reason}` : ""}` : "—",
      position.exit_date ? `${position.exit_date}${position.exit_close == null ? "" : ` at ${fmt.price(position.exit_close)}`}` : "—",
      String(position.horizon_days),
      position.excess_return == null ? "—" : fmt.pct(position.excess_return),
      position.superseded_by ? "corrected" : "—"
    ],
    detail: detailBlock(
      el("div", {}, "sector excess ", position.sector_excess_return == null ? "—" : fmt.pct(position.sector_excess_return)),
      position.unpriced_reason ? el("div", {}, "unpriced: ", position.unpriced_reason) : el("div", {}, "priced at the close"),
      position.superseded_by ? el("div", {}, "superseded by ", position.superseded_by) : null)
  })));
}

function bookSection(side, book) {
  const title = side === "long" ? "Long book" : "Short book";
  return el("section", { "aria-label": title },
    label(title),
    el("p", { class: "book-line" },
      book
        ? `${book.d} · Equal weight · notional ${fmt.money(book.notional)} · ${fmt.money(book.slot_notional)} per slot`
        : "No book yet · Equal weight"),
    book
      ? positionsTable(book)
      : empty(`No ${side} book`, "Books are built from the next daily snapshot at AIX ≥ 58."));
}

function cohortsSection(cohorts) {
  const open = cohorts.cohorts.filter((row) => row.label === "open");
  const closed = cohorts.cohorts.filter((row) => row.label === "closed");
  return el("section", { "aria-label": "Cohorts and closed outcomes" },
    label("Cohorts"),
    el("dl", { class: "figures" },
      figure("open", String(open.length)),
      figure("closed", String(closed.length)),
      figure("unpriced", String(cohorts.counts.unpriced))),
    cohorts.cohorts.length
      ? dataTable("Cohorts", [
        { label: "ticker" },
        { label: "state" },
        { label: "horizon", class: "num" },
        { label: "AIX", class: "num" },
        { label: "observed" },
        { label: "entry" },
        { label: "exit" },
        { label: "excess", class: "num" }
      ], cohorts.cohorts.map((row) => ({
        cells: [
          el("a", { class: "tick", href: `#/company/${encodeURIComponent(row.ticker)}` }, row.ticker),
          stateText(row.label),
          `${row.horizon_days}d`,
          row.aix == null ? "—" : String(row.aix),
          fmt.date(row.observed_at.slice(0, 10)),
          row.entry_date ?? "—",
          row.exit_date ?? "—",
          row.excess_return == null ? "—" : fmt.pct(row.excess_return)
        ],
        detail: detailBlock(
          el("div", {}, "observed ", fmt.dateFull(row.observed_at.slice(0, 10)), " · ", row.label),
          row.unpriced_reason ? el("div", {}, "unpriced: ", row.unpriced_reason) : null,
          row.superseded_by ? el("div", {}, "corrected by ", row.superseded_by) : null)
      })))
      : empty("No cohorts yet", "A cohort opens on the first live signal and settles only when its horizon closes."));
}

function unpricedSection(counts) {
  return el("section", { "aria-label": "Unpriced days" },
    label("unpriced days"),
    counts.unpriced.items.length
      ? dataTable("Unpriced days", [
        { label: "reason" },
        { label: "cohorts", class: "num" },
        { label: "picks", class: "num" },
        { label: "state" }
      ], counts.unpriced.items.map((row) => ({
        cells: [row.reason, String(row.cohorts), String(row.positions), toneText("unpriced", "negative")]
      })))
      : empty("No unpriced days", "A bad price night would appear here with its reason."));
}

function correctionsSection(corrections) {
  return el("section", { "aria-label": "Correction events" },
    label("correction events"),
    corrections.length
      ? dataTable("Correction events", [
        { label: "event" },
        { label: "when" },
        { label: "accession" },
        { label: "note" },
        { label: "superseded by" }
      ], corrections.map((event) => ({
        cells: [
          event.label,
          fmt.stamp(event.at),
          event.accession ?? "—",
          event.note ?? "—",
          event.superseded_by ?? "—"
        ]
      })))
      : empty("No corrections", "A superseded or withdrawn filing appends an event here."));
}

export async function renderLedger(ctx) {
  if (ctx.meta.demo) {
    ctx.setCount("no ledger");
    return demoPage();
  }

  const metaLine = el("div");
  const strip = el("div", {}, el("div", { class: "skeleton" }));
  const body = el("div", {}, skeletonRows(6));
  const page = el("div", {}, metaLine, strip, body);

  async function load() {
    const [summary, longBooks, shortBooks, cohorts, status] = await Promise.all([
      api.ledger(),
      api.ledgerBooks({ side: "long" }),
      api.ledgerBooks({ side: "short" }),
      api.ledgerCohorts(),
      api.ingestStatus()
    ]);

    mount(metaLine, ledgerLine(summary));
    const cohortCounts = summary.counts.cohorts;
    ctx.setCount(`${cohortCounts.open + cohortCounts.closed + cohortCounts.unpriced + cohortCounts.superseded} cohorts`);
    mount(strip, healthStrip(status));

    if (summary.empty) {
      mount(body,
        el("section", { "aria-label": "Empty ledger" },
          empty("Results arrive after the first horizon",
            "The ledger is empty. A signal opens a cohort at the next close, then the 5-day result lands after five trading days and the 20-day after twenty. Nothing is backfilled into the ledger.")),
        successRead(summary.success_read),
        killClock(summary.kill_clock),
        metrics(summary.metrics),
        bookSection("long", null),
        bookSection("short", null),
        unpricedSection(summary.counts),
        correctionsSection(summary.corrections));
      return;
    }

    mount(body,
      successRead(summary.success_read),
      killClock(summary.kill_clock),
      metrics(summary.metrics),
      bookSection("long", longBooks.books[0] ?? null),
      bookSection("short", shortBooks.books[0] ?? null),
      cohortsSection(cohorts),
      unpricedSection(summary.counts),
      correctionsSection(summary.corrections));
  }

  load().catch((err) => mount(body, empty("The ledger did not answer", err.message)));
  return page;
}

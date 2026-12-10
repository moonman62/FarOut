// The paper ledger page: the pre-registered scoreboard, its verdict and the evidence behind it.
// Demo mode has no ledger, so the page gates on the database's mode rather than the route.

import { api } from "../api.js";
import {
  el, mount, empty, fmt, sectionHead, pageHead, dataTable, detailBlock, skeletonRows
} from "../ui.js";

const HEALTH = {
  ok: { label: "Ok", tone: "positive" },
  throttled: { label: "Throttled", tone: "warning" },
  partial: { label: "Degraded", tone: "warning" },
  failed: { label: "Failed", tone: "negative" },
  running: { label: "Running", tone: "muted" },
  stale: { label: "Stale run", tone: "warning" },
  skipped: { label: "Skipped", tone: "muted" },
  never: { label: "Never run", tone: "muted" }
};

const LABELS = { open: "open", closed: "closed", unpriced: "unpriced", superseded: "superseded" };

function pct(value, digits = 2) {
  return value == null ? "—" : fmt.pct(value, digits);
}

function labelText(value) {
  return el("span", { class: "text-label" }, LABELS[value] ?? value);
}

function toneText(text, tone) {
  return el("span", { class: `text-label ${tone ?? ""}` }, text);
}

function pageHeadNode(metaNode) {
  return el("div", {},
    pageHead({
      eyebrow: "Forward paper ledger",
      title: "The scoreboard.",
      standfirst: "Every live signal becomes a virtual position and both directions get an equal-weight paper book. Rules were fixed before the data arrived: five thresholds at 60 trading days, retired at 120 without a positive read."
    }),
    metaNode);
}

function demoPage() {
  return el("div", {},
    pageHeadNode(el("div", { class: "head-meta" })),
    empty("Demo mode has no ledger",
      "The demo desk carries authored signals only. The forward ledger exists on the live desk, where real Form 4 filings open paper cohorts after the first ingest night.",
      el("a", { class: "btn", href: "#/methodology" }, "Read the live method"))
  );
}

function healthStrip(status) {
  const health = HEALTH[status.health] ?? HEALTH.never;
  const lastRun = status.last_run;
  const lastSuccess = status.last_success;

  return el("section", { class: "ledger-strip", dataset: { health: status.health }, "aria-label": "Ingest health" },
    el("div", { class: "strip-head" },
      el("h2", {}, "Ingest health"),
      toneText(health.label, health.tone)),
    el("dl", { class: "figures" },
      el("div", { class: "figure" },
        el("dt", { class: "strip-label" }, "Last run"),
        el("dd", { class: "small" }, lastRun ? `${fmt.stamp(lastRun.started_at)} · ${lastRun.status}` : "never")),
      el("div", { class: "figure" },
        el("dt", { class: "strip-label" }, "Last success"),
        el("dd", { class: "small" }, lastSuccess ? fmt.stamp(lastSuccess.started_at) : "none")),
      el("div", { class: "figure" },
        el("dt", { class: "strip-label" }, "Rejects (latest run)"),
        el("dd", { class: "small" }, String(lastRun?.rejects ?? 0))),
      el("div", { class: "figure" },
        el("dt", { class: "strip-label" }, "Live signals"),
        el("dd", { class: "small" }, String(status.counts.live_signals)))),
    status.errors?.length
      ? el("div", { class: "strip-errors" },
        el("b", { class: "strip-label" }, "Current errors"),
        ...status.errors.map((error) => el("p", { class: "sub negative" },
          `${error.status} · ${error.started_at} · ${error.error}`)))
      : null,
    el("p", { class: "sub", style: { "margin-top": "8px" } },
      "A ledger failure makes the night degraded, never a success. ",
      el("a", { href: "#/filings" }, "Open the filings inbox"))
  );
}

function verdict(read) {
  if (!read.ready) return toneText("Pending read", "warning");
  return read.status === "pass" ? toneText("Pass", "positive") : toneText("Miss", "negative");
}

function thresholdValue(row) {
  if (row.value == null) return "—";
  if (row.unit === "count") return String(row.value);
  if (row.id === "ic") return row.value.toFixed(2);
  return pct(row.value);
}

function thresholdTable(read) {
  return dataTable("Success thresholds", [
    { label: "Threshold" },
    { label: "Target" },
    { label: "Value", numeric: true },
    { label: "n", numeric: true },
    { label: "Progress" },
    { label: "State" }
  ], read.thresholds.map((row) => {
    const target = row.unit === "count"
      ? `≥ ${row.target}`
      : row.id === "ic" ? `≥ ${row.target.toFixed(2)}` : `> ${(row.target * 100).toFixed(0)}%`;
    const width = row.progress == null ? 0 : Math.round(row.progress * 100);
    return {
      className: "threshold-row",
      cells: [
        el("div", {}, row.label, row.thin ? el("div", {}, el("span", { class: "thin-label" }, "thin sample")) : null),
        target,
        el("span", { class: row.met ? "positive" : "" }, thresholdValue(row)),
        String(row.n),
        el("span", { class: `bar${row.met ? " met" : ""}`, "aria-hidden": "true" }, el("i", { style: { width: `${width}%` } })),
        toneText(row.met ? "met" : "tracking", row.met ? "positive" : "muted")
      ]
    };
  }));
}

function successRead(read) {
  const day = Math.min(read.elapsed_days, read.window_days);
  return el("section", { class: "section", "aria-label": "Success read" },
    sectionHead("Success read", "Pre-registered thresholds, read at 60 trading days"),
    el("div", { class: "figures" },
      el("div", { class: "figure" }, el("dt", { class: "strip-label" }, "Verdict"), el("dd", {}, verdict(read))),
      el("div", { class: "figure" }, el("dt", { class: "strip-label" }, "Day" ), el("dd", {}, `${day}/${read.window_days}`)),
      el("div", { class: "figure" }, el("dt", { class: "strip-label" }, "Tracking" ), el("dd", {}, `${read.met_count}/${read.threshold_count}`)),
      el("div", { class: "figure" }, el("dt", { class: "strip-label" }, "Remaining" ), el("dd", {}, String(read.remaining_days)))),
    thresholdTable(read)
  );
}

function killClock(clock) {
  return el("section", { class: "section", "aria-label": "Kill clock" },
    sectionHead("Kill clock", "Retire AIX at 120 days without a positive read"),
    el("div", { class: "figures" },
      el("div", { class: "figure" },
        el("dt", { class: "strip-label" }, "Status"),
        el("dd", null, toneText(clock.triggered ? "Kill reached, no pass" : clock.reached ? "Kill day reached" : "Running", clock.triggered ? "negative" : clock.reached ? "warning" : "muted"))),
      el("div", { class: "figure" }, el("dt", { class: "strip-label" }, "Day" ), el("dd", {}, `${clock.elapsed_days}/${clock.limit_days}`)),
      el("div", { class: "figure" }, el("dt", { class: "strip-label" }, "Remaining" ), el("dd", {}, String(clock.days_remaining)))),
    el("div", { class: "kill-bar", "aria-hidden": "true" },
      el("i", { style: { width: `${Math.round((clock.elapsed_days / clock.limit_days) * 100)}%` } })),
    clock.started_on ? el("p", { class: "sub" }, "Clock started ", fmt.dateFull(clock.started_on), ".") : null
  );
}

function metrics(metrics) {
  const five = metrics.cohorts[5];
  return el("section", { class: "section", "aria-label": "Information coefficient and drawdown" },
    sectionHead("IC and drawdown", "Never shown without its sample"),
    el("dl", { class: "figures" },
      el("div", { class: "figure" },
        el("dt", { class: "strip-label" }, "Information coefficient (5-day)"),
        el("dd", {}, five.ic == null ? "—" : five.ic.toFixed(2)),
        el("span", { class: "sub" }, "n=", String(five.ic_n)),
        five.ic_thin ? el("div", {}, el("span", { class: "thin-label" }, "thin sample")) : null),
      el("div", { class: "figure" },
        el("dt", { class: "strip-label" }, "Long drawdown"),
        el("dd", {}, pct(metrics.books.long.drawdown)),
        el("span", { class: "sub" }, "n=", String(metrics.books.long.days), " days"),
        metrics.books.long.drawdown_thin ? el("div", {}, el("span", { class: "thin-label" }, "thin sample")) : null),
      el("div", { class: "figure" },
        el("dt", { class: "strip-label" }, "Short drawdown"),
        el("dd", {}, pct(metrics.books.short.drawdown)),
        el("span", { class: "sub" }, "n=", String(metrics.books.short.days), " days"),
        metrics.books.short.drawdown_thin ? el("div", {}, el("span", { class: "thin-label" }, "thin sample")) : null))
  );
}

function positionsTable(book) {
  return dataTable("Book positions", [
    { label: "Rank" },
    { label: "Ticker" },
    { label: "State" },
    { label: "AIX", numeric: true },
    { label: "Entry" },
    { label: "Exit" },
    { label: "Days", numeric: true },
    { label: "Excess", numeric: true },
    { label: "Correction" }
  ], book.positions.map((position) => ({
    cells: [
      el("span", { class: "rank" }, `#${position.rank}`),
      el("a", { class: "ticker", href: `#/issuer/${encodeURIComponent(position.ticker)}` }, position.ticker),
      labelText(position.label),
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
  return el("section", { class: "section", "aria-label": title },
    sectionHead(title, "Equal weight · 15 bps round trip · unlevered"),
    el("p", { class: "sub" },
      book
        ? `${book.d} · notional ${fmt.money(book.notional)} · ${fmt.money(book.slot_notional)} per equal-weight slot`
        : "No book yet."),
    book
      ? positionsTable(book)
      : empty(`No ${side} book`, "Books are built from the next daily snapshot at AIX ≥ 58.")
  );
}

function cohortsSection(cohorts) {
  const open = cohorts.cohorts.filter((row) => row.label === "open");
  const closed = cohorts.cohorts.filter((row) => row.label === "closed");
  return el("section", { class: "section", "aria-label": "Cohorts and closed outcomes" },
    sectionHead("Cohorts", "Every signal opens a 5-day primary and 20-day secondary cohort"),
    el("div", { class: "figures" },
      el("div", { class: "figure" }, el("dt", { class: "strip-label" }, "Open"), el("dd", {}, String(open.length))),
      el("div", { class: "figure" }, el("dt", { class: "strip-label" }, "Closed"), el("dd", {}, String(closed.length))),
      el("div", { class: "figure" }, el("dt", { class: "strip-label" }, "Unpriced"), el("dd", {}, String(cohorts.counts.unpriced)))),
    cohorts.cohorts.length
      ? dataTable("Cohorts", [
        { label: "Ticker" },
        { label: "State" },
        { label: "Horizon", numeric: true },
        { label: "AIX", numeric: true },
        { label: "Observed" },
        { label: "Entry" },
        { label: "Exit" },
        { label: "Excess", numeric: true }
      ], cohorts.cohorts.map((row) => ({
        cells: [
          el("a", { class: "ticker", href: `#/issuer/${encodeURIComponent(row.ticker)}` }, row.ticker),
          labelText(row.label),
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
      : empty("No cohorts yet", "A cohort opens on the first live signal and settles only when its horizon closes.")
  );
}

function unpricedSection(counts) {
  return el("section", { class: "section", "aria-label": "Unpriced days" },
    sectionHead("Unpriced days", "Excluded from metrics, never filled at a guess"),
    counts.unpriced.items.length
      ? dataTable("Unpriced days", [
        { label: "Reason" },
        { label: "Cohorts", numeric: true },
        { label: "Picks", numeric: true },
        { label: "State" }
      ], counts.unpriced.items.map((row) => ({
        cells: [row.reason, String(row.cohorts), String(row.positions), toneText("unpriced", "warning")]
      })))
      : empty("No unpriced days", "A bad price night would appear here with its reason.")
  );
}

function correctionsSection(corrections) {
  return el("section", { class: "section", "aria-label": "Correction events" },
    sectionHead("Correction events", "Append-only; a fill is never rewritten"),
    corrections.length
      ? dataTable("Correction events", [
        { label: "Event" },
        { label: "When" },
        { label: "Accession" },
        { label: "Note" },
        { label: "Superseded by" }
      ], corrections.map((event) => ({
        cells: [
          event.label,
          fmt.stamp(event.at),
          event.accession ?? "—",
          event.note ?? "—",
          event.superseded_by ?? "—"
        ]
      })))
      : empty("No corrections", "A superseded or withdrawn filing appends an event here.")
  );
}

export async function renderLedger(ctx) {
  if (ctx.meta.demo) return demoPage();

  const meta = el("p", { class: "head-meta" });
  const strip = el("div", {}, el("div", { class: "skeleton", style: { height: "120px" } }));
  const body = el("div", {}, skeletonRows(6));
  const page = el("div", {}, pageHeadNode(meta), strip, body);

  async function load() {
    const [summary, longBooks, shortBooks, cohorts, status] = await Promise.all([
      api.ledger(),
      api.ledgerBooks({ side: "long" }),
      api.ledgerBooks({ side: "short" }),
      api.ledgerCohorts(),
      api.ingestStatus()
    ]);

    mount(meta,
      el("span", {}, "rules_version ", summary.rules_version),
      el("span", {}, "Paper · equal weight"),
      summary.as_of ? el("span", {}, "as of ", fmt.stamp(summary.as_of)) : null,
      el("span", {}, "thin floor n=", summary.thin_sample == null ? "—" : String(summary.thin_sample)));

    mount(strip, healthStrip(status));

    if (summary.empty) {
      mount(body,
        el("section", { class: "section" },
          empty("Results arrive after the first horizon",
            "The ledger is empty. A signal opens a cohort at the next close, then the 5-day result lands after five trading days and the 20-day after twenty. Nothing is backfilled into the ledger.")),
        successRead(summary.success_read),
        killClock(summary.kill_clock),
        metrics(summary.metrics),
        bookSection("long", null),
        bookSection("short", null),
        unpricedSection(summary.counts),
        correctionsSection(summary.corrections)
      );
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
      correctionsSection(summary.corrections)
    );
  }

  load().catch((err) => mount(body, empty("The ledger did not answer", err.message)));
  return page;
}

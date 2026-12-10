// The paper ledger page: the pre-registered scoreboard, its verdict and the evidence behind it.
// Demo mode has no ledger, so the page gates on the database's mode rather than the route.

import { api } from "../api.js";
import { el, mount, chip, empty, fmt, sectionHead } from "../ui.js";

const HEALTH = {
  ok: { label: "Ok", tone: "positive" },
  throttled: { label: "Throttled", tone: "warn" },
  partial: { label: "Degraded", tone: "warn" },
  failed: { label: "Failed", tone: "negative" },
  running: { label: "Running", tone: "muted" },
  stale: { label: "Stale run", tone: "warn" },
  skipped: { label: "Skipped", tone: "muted" },
  never: { label: "Never run", tone: "muted" }
};

const LABELS = {
  open: { text: "open", tone: "" },
  closed: { text: "closed", tone: "" },
  unpriced: { text: "unpriced", tone: "warn" },
  superseded: { text: "superseded", tone: "warn" }
};

/** Ratio as a signed percentage, or an em dash when the sample is empty. */
function pct(value, digits = 2) {
  return value == null ? "—" : fmt.pct(value, digits);
}

function labelChip(value) {
  const label = LABELS[value] ?? { text: value, tone: "" };
  return el("span", { class: `chip ${label.tone}` }, label.text);
}

function head(metaNode = el("div", { class: "head-meta" })) {
  return el("div", { class: "page-head" },
    el("div", {},
      el("p", { class: "eyebrow" }, "Forward paper ledger"),
      el("h1", { class: "display" }, "The scoreboard."),
      el("p", { class: "lede" }, "Every live signal becomes a virtual position and both directions get an equal-weight paper book. Rules were fixed before the data arrived, so the verdict is mechanical: five thresholds at 60 trading days, retired at 120 without a positive read. Nothing here is an execution record.")),
    metaNode
  );
}

function demoPage() {
  return el("div", {},
    head(),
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
      el("span", { class: `chip ${health.tone}` }, health.label)),
    el("div", { class: "strip-grid" },
      el("div", {},
        el("span", { class: "strip-label" }, "Last run"),
        el("b", {}, lastRun ? `${fmt.stamp(lastRun.started_at)} · ${lastRun.status}` : "never"),
        lastRun?.rejects ? el("span", { class: "chip warn" }, `${lastRun.rejects} rejects`) : null),
      el("div", {},
        el("span", { class: "strip-label" }, "Last success"),
        el("b", {}, lastSuccess ? fmt.stamp(lastSuccess.started_at) : "none")),
      el("div", {},
        el("span", { class: "strip-label" }, "Rejects (latest run)"),
        el("b", {}, String(lastRun?.rejects ?? 0))),
      el("div", {},
        el("span", { class: "strip-label" }, "Live signals"),
        el("b", {}, String(status.counts.live_signals)))
    ),
    status.errors?.length
      ? el("div", { class: "strip-errors" },
          el("b", {}, "Current errors"),
          ...status.errors.map((error) => el("p", { class: "small warn" },
            `${error.status} · ${error.started_at} · ${error.error}`)))
      : null,
    el("p", { class: "small faint" },
      "A ledger failure makes the night ", el("b", {}, "degraded"), ", never a success. ",
      el("a", { href: "#/filings" }, "Open the filings inbox"))
  );
}

function verdictChip(read) {
  if (!read.ready) return el("span", { class: "chip warn" }, "Pending read");
  return read.status === "pass"
    ? el("span", { class: "chip positive" }, "Pass")
    : el("span", { class: "chip negative" }, "Miss");
}

function thresholdValue(row) {
  if (row.value == null) return "—";
  if (row.unit === "count") return String(row.value);
  if (row.id === "ic") return row.value.toFixed(2);
  return pct(row.value);
}

function thresholdRow(row) {
  const target = row.unit === "count"
    ? `≥ ${row.target}`
    : row.id === "ic" ? `≥ ${row.target.toFixed(2)}` : `> ${(row.target * 100).toFixed(0)}%`;
  const width = row.progress == null ? 0 : Math.round(row.progress * 100);
  return el("div", { class: "threshold-row", dataset: { met: row.met ? "true" : "false", thin: row.thin ? "true" : "false" } },
    el("div", {},
      el("b", {}, row.label),
      el("div", { class: "row-sub" }, "target ", target, " · n=", String(row.n),
        row.thin ? el("span", { class: "thin-label" }, "thin sample") : null)),
    el("div", { class: "threshold-value" },
      el("b", { class: row.met ? "positive" : "" }, thresholdValue(row)),
      el("span", { class: "bar", "aria-hidden": "true" },
        el("i", { style: { width: `${width}%` } }))),
    el("span", { class: row.met ? "chip positive" : "chip" }, row.met ? "met" : "tracking")
  );
}

function successRead(read) {
  const day = Math.min(read.elapsed_days, read.window_days);
  return el("section", { class: "section", "aria-label": "Success read" },
    sectionHead("Success read", "Pre-registered thresholds, read at 60 trading days"),
    el("div", { class: "read-head" },
      verdictChip(read),
      el("span", { class: "small mono" }, `Day ${day} of ${read.window_days} · ${read.remaining_days} remaining`),
      el("span", { class: "count-note" }, `${read.met_count} of ${read.threshold_count} tracking`)),
    read.ready && read.status === "pass"
      ? el("p", { class: "small positive" }, "Every pre-registered threshold is met. Keep the rules and let the sample grow.")
      : read.ready
        ? el("p", { class: "small negative" }, "At least one threshold missed at the read. The kill clock still runs to 120.")
        : el("p", { class: "small faint" }, "The read only counts at 60 trading days; the numbers are progress, not a verdict."),
    el("div", { class: "thresholds" }, read.thresholds.map(thresholdRow))
  );
}

function killClock(clock) {
  return el("section", { class: "section", "aria-label": "Kill clock" },
    sectionHead("Kill clock", "Retire AIX at 120 days without a positive read"),
    el("div", { class: "read-head" },
      el("span", { class: clock.triggered ? "chip negative" : clock.reached ? "chip warn" : "chip" },
        clock.triggered ? "Kill reached, no pass" : clock.reached ? "Kill day reached" : "Running"),
      el("span", { class: "small mono" }, `Day ${clock.elapsed_days} of ${clock.limit_days} · ${clock.days_remaining} remaining`)),
    el("div", { class: "bar kill-bar", "aria-hidden": "true" },
      el("i", { style: { width: `${Math.round((clock.elapsed_days / clock.limit_days) * 100)}%` } })),
    clock.started_on ? el("p", { class: "small faint" }, "Clock started ", fmt.dateFull(clock.started_on), ".") : null
  );
}

function metrics(metrics) {
  const five = metrics.cohorts[5];
  return el("section", { class: "section", "aria-label": "Information coefficient and drawdown" },
    sectionHead("IC and drawdown", "Never shown without its sample"),
    el("div", { class: "metric-grid" },
      el("div", { class: "metric" },
        el("span", { class: "strip-label" }, "Information coefficient (5-day)"),
        el("b", {}, five.ic == null ? "—" : five.ic.toFixed(2)),
        el("span", { class: "row-sub" }, "n=", String(five.ic_n)),
        five.ic_thin ? el("span", { class: "thin-label" }, "thin sample") : null),
      el("div", { class: "metric" },
        el("span", { class: "strip-label" }, "Long drawdown"),
        el("b", {}, pct(metrics.books.long.drawdown)),
        el("span", { class: "row-sub" }, "n=", String(metrics.books.long.days), " days"),
        metrics.books.long.drawdown_thin ? el("span", { class: "thin-label" }, "thin sample") : null),
      el("div", { class: "metric" },
        el("span", { class: "strip-label" }, "Short drawdown"),
        el("b", {}, pct(metrics.books.short.drawdown)),
        el("span", { class: "row-sub" }, "n=", String(metrics.books.short.days), " days"),
        metrics.books.short.drawdown_thin ? el("span", { class: "thin-label" }, "thin sample") : null)
    )
  );
}

function positionRow(position) {
  return el("div", { class: "row-item" },
    el("div", {},
      el("div", {},
        el("span", { class: "rank" }, `#${position.rank}`), " ",
        el("a", { class: "ticker-link", href: `#/issuer/${encodeURIComponent(position.ticker)}` }, position.ticker),
        " ", labelChip(position.label), " ", el("span", { class: "chip" }, `AIX ${position.aix}`)),
      el("div", { class: "row-sub" },
        "entry ", position.entry_date ?? "—", position.entry_close == null ? "" : ` at ${fmt.price(position.entry_close)}`,
        " · exit ", position.exit_date ?? "—",
        position.exit_close == null ? "" : ` at ${fmt.price(position.exit_close)}`,
        " · ", String(position.horizon_days), "d",
        position.unpriced_reason ? ` · ${position.unpriced_reason}` : ""),
      position.excess_return == null ? null : el("div", { class: "row-sub" },
        "excess ", fmt.pct(position.excess_return), " vs SPY",
        position.sector_excess_return == null ? "" : ` · sector ${fmt.pct(position.sector_excess_return)}`)),
    position.superseded_by ? el("span", { class: "chip warn" }, "corrected") : null
  );
}

function bookSection(side, book) {
  const title = side === "long" ? "Long book" : "Short book";
  return el("section", { class: "section", "aria-label": `${title}` },
    sectionHead(title, "Equal weight · 15 bps round trip · unlevered"),
    el("p", { class: "small faint" },
      book
        ? `${book.d} · notional ${fmt.money(book.notional)} · ${fmt.money(book.slot_notional)} per equal-weight slot`
        : "No book yet."),
    book
      ? el("div", { class: "list" }, book.positions.map(positionRow))
      : empty(`No ${side} book`, "Books are built from the next daily snapshot at AIX ≥ 58.")
  );
}

function cohortRow(row) {
  return el("div", { class: "row-item" },
    el("div", {},
      el("div", {},
        el("a", { class: "ticker-link", href: `#/issuer/${encodeURIComponent(row.ticker)}` }, row.ticker),
        " ", labelChip(row.label), " ",
        el("span", { class: "chip" }, `${row.horizon_days}d`),
        row.aix == null ? null : el("span", { class: "chip" }, `AIX ${row.aix}`)),
      el("div", { class: "row-sub" },
        "observed ", fmt.date(row.observed_at.slice(0, 10)),
        " · entry ", row.entry_date ?? "—", row.entry_close == null ? "" : ` at ${fmt.price(row.entry_close)}`,
        " · exit ", row.exit_date ?? "—",
        row.unpriced_reason ? ` · ${row.unpriced_reason}` : ""),
      row.excess_return == null ? null : el("div", { class: "row-sub" }, "excess ", fmt.pct(row.excess_return), " vs SPY")),
    row.superseded_by ? el("span", { class: "chip warn" }, "corrected") : null
  );
}

function cohortsSection(cohorts) {
  const open = cohorts.cohorts.filter((row) => row.label === "open");
  const closed = cohorts.cohorts.filter((row) => row.label === "closed");
  return el("section", { class: "section", "aria-label": "Cohorts and closed outcomes" },
    sectionHead("Cohorts", "Every signal opens a 5-day primary and 20-day secondary cohort"),
    el("div", { class: "filterbar" },
      chip(`${open.length} open`), chip(`${closed.length} closed`, closed.length ? "warn" : ""),
      chip(`${cohorts.counts.unpriced} unpriced`)),
    cohorts.cohorts.length
      ? el("div", { class: "list" }, cohorts.cohorts.map(cohortRow))
      : empty("No cohorts yet", "A cohort opens on the first live signal and settles only when its horizon closes.")
  );
}

function unpricedSection(counts) {
  return el("section", { class: "section", "aria-label": "Unpriced days" },
    sectionHead("Unpriced days", "Excluded from metrics, never filled at a guess"),
    counts.unpriced.items.length
      ? el("div", { class: "list" }, counts.unpriced.items.map((row) =>
          el("div", { class: "row-item" },
            el("div", {},
              el("b", {}, row.reason),
              el("div", { class: "row-sub" }, `${row.cohorts} cohort(s) · ${row.positions} pick(s)`)),
            el("span", { class: "chip warn" }, "unpriced"))))
      : empty("No unpriced days", "A bad price night would appear here with its reason.")
  );
}

function correctionsSection(corrections) {
  return el("section", { class: "section", "aria-label": "Correction events" },
    sectionHead("Correction events", "Append-only; a fill is never rewritten"),
    corrections.length
      ? el("div", { class: "list" }, corrections.map((event) =>
          el("div", { class: "row-item" },
            el("div", {},
              el("b", {}, event.label),
              el("div", { class: "row-sub" }, fmt.stamp(event.at), event.accession ? ` · ${event.accession}` : ""),
              event.note ? el("p", { class: "small" }, event.note) : null),
            event.superseded_by ? el("span", { class: "chip warn" }, `by ${event.superseded_by}`) : null)))
      : empty("No corrections", "A superseded or withdrawn filing appends an event here.")
  );
}

export async function renderLedger(ctx) {
  if (ctx.meta.demo) return demoPage();

  const meta = el("div", { class: "head-meta" });
  const strip = el("div", { class: "skeleton", style: { height: "120px" } });
  const body = el("div", {}, el("div", { class: "skeleton", style: { height: "260px" } }));
  const page = el("div", {}, head(meta), strip, body);

  async function load() {
    const [summary, longBooks, shortBooks, cohorts, status] = await Promise.all([
      api.ledger(),
      api.ledgerBooks({ side: "long" }),
      api.ledgerBooks({ side: "short" }),
      api.ledgerCohorts(),
      api.ingestStatus()
    ]);

    mount(meta,
      el("div", {}, "Rules ", summary.rules_version),
      el("div", {}, "Paper · equal weight"),
      summary.as_of ? el("div", {}, "as of ", fmt.stamp(summary.as_of)) : null,
      el("div", {}, "thin floor n=", String(summary.thin_sample)));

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

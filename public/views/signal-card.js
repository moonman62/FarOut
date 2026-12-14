import { el, fmt, arrow, dataTable, detailBlock } from "../ui.js";

function unpriced(signal) {
  return signal.components?.priced === false || signal.priced === false;
}

function nonFit(signal) {
  return signal.components?.strength_model === "band_midpoint" && signal.components?.committee_fit === false;
}

const SOURCE_LABEL = {
  sec_form4: "Form 4", sec_13f: "13F-HR", sec_8k: "8-K", sec_10q: "10-Q", sec_10k: "10-K",
  house_stock_act: "House STOCK Act", senate_stock_act: "Senate STOCK Act",
  finra_short_interest: "FINRA short interest", exchange_options_summary: "Options summary",
  aggregator: "Aggregator", social: "Social"
};

/** Inline provenance behind the row's disclosure control. */
export function signalDetail(signal) {
  const evidence = signal.evidence ?? {};
  const components = signal.components ?? {};
  const crowding = components.crowding ?? signal.crowding;
  return detailBlock(
    el("div", {}, "source ", el("a", { href: signal.source_url, target: "_blank", rel: "noopener noreferrer" },
      signal.accession ?? signal.source_ref ?? signal.source_kind)),
    el("blockquote", { class: "excerpt" }, `“${signal.excerpt}”`),
    el("div", {}, `informed ${fmt.stamp(signal.informed_at)} · observed ${fmt.stamp(signal.observed_at)} · ${evidence.lag_days ?? signal.lag_days} day lag · provenance ${Number(signal.provenance_quality).toFixed(2)} · crowding ${crowding == null ? "—" : `${Math.round(crowding * 100)}%`}`),
    el("div", {}, `signal #${signal.id} · ${SOURCE_LABEL[signal.source_kind] ?? signal.source_kind} · weight ${evidence.weight ?? "—"}`),
    signal.components?.strength_model === "band_midpoint"
      ? el("div", {},
          `assertion ${fmt.amountBand(signal.amount_low, signal.amount_high)} · ${signal.relationship ?? "self"} owner · ` +
          `${signal.components.committee_fit ? "committee fit" : "non-fit"}`
            + (signal.components.priced ? "" : " · unpriced"))
      : null,
    ...(signal.reasons ?? []).map((reason) => el("div", {}, reason)));
}

/** One table row plus its hidden provenance row. */
export function signalRow(signal, { showTicker = true } = {}) {
  const evidence = signal.evidence ?? {};
  const components = signal.components ?? {};
  const crowding = components.crowding ?? signal.crowding;
  const strength = components.strength ?? signal.strength;
  const edge = evidence.edge_remaining;
  const cells = [
    el("div", {}, fmt.date(signal.observed_at),
      el("div", { class: "sub" }, evidence.age_days != null ? fmt.ago(evidence.age_days) : "")),
    showTicker ? el("a", { class: "tick", href: `#/company/${encodeURIComponent(signal.ticker)}` }, signal.ticker) : null,
    el("div", {},
      el("div", { class: "evidence-title" }, signal.title),
      el("div", { class: "evidence-detail" }, signal.detail),
      signal.components?.strength_model === "band_midpoint"
        ? el("div", { class: "evidence-meta" },
            `${signal.relationship ?? "self"} owner`,
            ` · ${fmt.amountBand(signal.amount_low, signal.amount_high)}`,
            signal.components.committee_fit
              ? el("span", { class: "fit" }, " · committee fit")
              : el("span", { class: "nonfit" }, " · non-fit"))
        : null),
    el("span", {}, arrow(signal.direction)),
    `${strength}/5`,
    `${signal.lag_days}d`,
    edge == null ? "—" : `${Math.round(edge * 100)}%`,
    signal.actor
      ? el("a", { href: `#/person/${encodeURIComponent(signal.actor.id)}` }, signal.actor.name,
        signal.actor.alpha != null ? ` · α${signal.actor.alpha.toFixed(2)}` : "")
      : "—",
    el("div", {},
      crowding == null ? "" : `${Math.round(crowding * 100)}% public`,
      unpriced(signal) ? el("div", { class: "up" }, "unpriced") : null,
      nonFit(signal) ? el("div", { class: "sub" }, "non-fit") : null)
  ];
  const cellClass = ["", "", "", "", "num", "num", "num", "", "num"];
  if (!showTicker) { cells.splice(1, 1); cellClass.splice(1, 1); }
  return { cells, cellClass, detail: signalDetail(signal) };
}

export function signalTable(caption, signals, opts = {}) {
  const showTicker = opts.showTicker !== false;
  const columns = [
    { label: "observed" },
    ...(showTicker ? [{ label: "ticker" }] : []),
    { label: "signal" },
    { label: "direction" },
    { label: "strength", class: "num" },
    { label: "lag", class: "num" },
    { label: "edge left", class: "num" },
    { label: "actor" },
    { label: "public", class: "num" }
  ];
  return dataTable(caption, columns, signals.map((signal) => signalRow(signal, { showTicker })), { expandLabel: "provenance" });
}

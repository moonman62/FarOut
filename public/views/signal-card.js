import { el, fmt, dirLabel, dataTable, detailBlock } from "../ui.js";

function unpriced(signal) {
  return signal.components?.priced === false || signal.priced === false;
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
    el("div", {}, "Source: ", el("a", { href: signal.source_url, target: "_blank", rel: "noopener noreferrer" }, signal.source_ref || signal.source_kind)),
    el("blockquote", {}, `“${signal.excerpt}”`),
    el("div", {}, `Informed ${fmt.dateFull(signal.informed_at)} · observed ${fmt.dateFull(signal.observed_at)} · ${evidence.lag_days ?? signal.lag_days} day lag · provenance ${Number(signal.provenance_quality).toFixed(2)} · crowding ${crowding == null ? "—" : `${Math.round(crowding * 100)}%`}`),
    el("div", {}, `Signal #${signal.id} · ${SOURCE_LABEL[signal.source_kind] ?? signal.source_kind} · weight ${evidence.weight ?? "—"}`),
    ...(signal.reasons ?? []).map((reason) => el("div", {}, reason))
  );
}

/** One table row plus its hidden provenance row. */
export function signalRow(signal, { showTicker = true } = {}) {
  const evidence = signal.evidence ?? {};
  const components = signal.components ?? {};
  const crowding = components.crowding ?? signal.crowding;
  const strength = components.strength ?? signal.strength;
  const edge = evidence.edge_remaining;
  const cells = [
    el("div", {}, fmt.date(signal.observed_at), el("div", { class: "sub" }, evidence.age_days != null ? fmt.ago(evidence.age_days) : "")),
    showTicker ? el("a", { class: "ticker", href: `#/issuer/${encodeURIComponent(signal.ticker)}` }, signal.ticker) : null,
    el("div", {}, signal.title, el("div", { class: "sub" }, signal.detail)),
    dirLabel(signal.direction),
    `${strength}/5`,
    `${signal.lag_days}d`,
    edge == null ? "—" : `${Math.round(edge * 100)}%`,
    signal.actor
      ? el("a", { href: `#/actor/${encodeURIComponent(signal.actor.id)}` }, signal.actor.name, signal.actor.alpha != null ? ` · α${signal.actor.alpha.toFixed(2)}` : "")
      : "—",
    el("div", { class: "sub" },
      crowding == null ? "" : `${Math.round(crowding * 100)}% public`,
      unpriced(signal) ? el("div", { class: "positive" }, "unpriced") : null)
  ];
  if (!showTicker) cells.splice(1, 1);
  return { cells, detail: signalDetail(signal) };
}

export function signalTable(caption, signals, opts = {}) {
  const showTicker = opts.showTicker !== false;
  const columns = [
    { label: "Observed" },
    ...(showTicker ? [{ label: "Ticker" }] : []),
    { label: "Signal" },
    { label: "Direction" },
    { label: "Strength", numeric: true },
    { label: "Lag", numeric: true },
    { label: "Edge left", numeric: true },
    { label: "Actor" },
    { label: "Public", numeric: true }
  ];
  return dataTable(caption, columns, signals.map((signal) => signalRow(signal, { showTicker })), { expandLabel: "Provenance" });
}

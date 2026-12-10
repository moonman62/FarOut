import { el, fmt, chip } from "../ui.js";

const SOURCE_LABEL = {
  sec_form4: "Form 4", sec_13f: "13F-HR", sec_8k: "8-K", sec_10q: "10-Q", sec_10k: "10-K",
  house_stock_act: "House STOCK Act", senate_stock_act: "Senate STOCK Act",
  finra_short_interest: "FINRA short interest", exchange_options_summary: "Options summary",
  aggregator: "Aggregator", social: "Social"
};

export function signalCard(signal, { showTicker = true } = {}) {
  const evidence = signal.evidence ?? {};
  const components = signal.components ?? {};
  const crowding = components.crowding ?? signal.crowding;
  const strength = components.strength ?? signal.strength;
  const unpriced = components.priced === false || signal.priced === false;
  const prov = el("div", { class: "prov", hidden: true },
    el("div", {}, "Source: ", el("a", { href: signal.source_url, target: "_blank", rel: "noopener noreferrer" }, signal.source_ref || signal.source_kind)),
    el("blockquote", {}, `“${signal.excerpt}”`),
    el("div", {}, `Informed ${fmt.dateFull(signal.informed_at)} · observed ${fmt.dateFull(signal.observed_at)} · ${evidence.lag_days ?? signal.lag_days} day lag · provenance ${Number(signal.provenance_quality).toFixed(2)} · crowding ${Math.round(crowding * 100)}%`),
    el("div", {}, `Signal #${signal.id} · ${SOURCE_LABEL[signal.source_kind] ?? signal.source_kind} · weight ${evidence.weight ?? "—"}`),
    ...(signal.reasons ?? []).map((reason) => el("div", {}, reason))
  );
  let open = false;

  const toggle = el("button", {
    class: "prov-toggle", type: "button", "aria-expanded": "false",
    onclick: () => {
      open = !open;
      prov.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.textContent = open ? "Hide provenance" : "Provenance";
    }
  }, "Provenance");

  return el("article", { class: "signal" },
    el("div", { class: "signal-main" },
      el("div", { class: "signal-date" },
        el("strong", {}, fmt.date(signal.observed_at)),
        el("span", {}, evidence.age_days != null ? fmt.ago(evidence.age_days) : "")),
      el("div", {},
        el("h3", { class: "signal-title" },
          showTicker ? el("a", { class: "ticker-link", href: `#/issuer/${encodeURIComponent(signal.ticker)}`, style: { "font-size": "13px", "margin-right": "8px" } }, signal.ticker) : null,
          signal.title),
        el("p", { class: "signal-detail" }, signal.detail),
        el("div", { class: "signal-meta" },
          el("span", { class: `dir dir-${signal.direction}` }, signal.direction),
          chip(`strength ${strength}/5`, strength >= 4 ? "warn" : ""),
          unpriced ? chip("unpriced", "warn") : null,
          components.cluster ? chip("cluster") : null,
          chip(`lag ${signal.lag_days}d`),
          chip(`${Math.round(crowding * 100)}% public`),
          evidence.edge_remaining != null ? chip(`edge left ${Math.round(evidence.edge_remaining * 100)}%`) : null,
          signal.actor ? el("a", { class: "actor-link", href: `#/actor/${encodeURIComponent(signal.actor.id)}` }, signal.actor.name, signal.actor.alpha != null ? ` · α${signal.actor.alpha.toFixed(2)}` : "") : null,
          el("span", { class: "spacer" }),
          toggle))
    ),
    prov
  );
}

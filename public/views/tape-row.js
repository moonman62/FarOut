// One ranked row, shared by the front door and the full tape so a row cannot read
// two ways in two places. The watch toggle is the only data access here.
import { api } from "../api.js";
import { el, axis, aix, band, arrow, drift, toast } from "../ui.js";

export function tapeRow(item, ctx, { rank = 0, labels = false } = {}) {
  const lag = item.components?.lag_days ?? 0;
  const href = `#/company/${encodeURIComponent(item.ticker)}`;

  return el("tr", {},
    rank ? el("td", { class: "rank" }, String(rank).padStart(2, "0")) : null,
    el("td", { class: "issuer", "data-label": "company and filing" },
      el("a", { class: "tick", href }, item.ticker),
      el("div", {}, el("a", { class: "issuer-name", href }, item.name)),
      item.sector ? el("div", { class: "sector" }, item.sector) : null,
      el("div", { class: "signal", title: item.top_signal ?? "No current signal" },
        item.top_signal ?? "No current signal"),
      el("div", { class: "ev" },
        `${item.signal_count} filing${item.signal_count === 1 ? "" : "s"} · `,
        watchButton(item, ctx))),
    el("td", { class: "lat", "data-label": "how long it stayed quiet" }, axis(lag, 14, labels)),
    el("td", { class: "score", "data-label": "signal score" },
      aix(item.aix, item.tier), band(item.tier)),
    el("td", { class: "facts", "data-label": "move since public" },
      arrow(item.direction), drift(item.priced_since, item.direction)));
}

function watchButton(item, ctx) {
  const btn = el("button", {
    class: "watch", type: "button", "aria-pressed": String(item.watched),
    onclick: async () => {
      try {
        if (item.watched) await api.unwatch(item.ticker);
        else await api.watch(item.ticker);
        item.watched = !item.watched;
        btn.textContent = item.watched ? "watching" : "watch";
        btn.setAttribute("aria-pressed", String(item.watched));
        toast(item.watched ? `${item.ticker} watched` : `${item.ticker} removed`);
        ctx.refreshAlerts();
      } catch (err) { toast(err.message, "error"); }
    }
  }, item.watched ? "watching" : "watch");
  return btn;
}

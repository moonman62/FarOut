import { api } from "../api.js";
import { el, mount, empty, fmt, toast } from "../ui.js";

export async function renderAlerts(ctx) {
  const head = el("div", { class: "page-head" },
    el("div", {},
      el("p", { class: "eyebrow" }, "Watchlist events"),
      el("h1", { class: "display" }, "What changed."),
      el("p", { class: "lede" }, "Alerts are generated when a tracked issuer receives a high-strength signal. Severity follows the signal, not the price."))
  );

  const list = el("div", {}, el("div", { class: "skeleton", style: { height: "90px" } }));
  const markAll = el("button", {
    class: "btn btn-sm", type: "button",
    onclick: async () => {
      try { await api.readAlerts({ all: true }); toast("All alerts read"); load(); ctx.refreshAlerts(); }
      catch (err) { toast(err.message, "error"); }
    }
  }, "Mark all read");

  async function load() {
    const data = await api.alerts();
    mount(list);
    if (!data.items.length) return mount(list, empty("No alerts", "Track an issuer to start receiving them."));
    const rows = el("div", { class: "list" });
    for (const a of data.items) {
      const actions = el("div", { style: { display: "flex", gap: "8px", "align-items": "center" } });
      if (a.source_url) actions.append(el("a", { class: "btn btn-sm", href: a.source_url, target: "_blank", rel: "noopener" }, "Filing"));
      if (!a.read_at) {
        actions.append(el("button", {
          class: "btn btn-sm", type: "button",
          onclick: async () => {
            try { await api.readAlerts({ ids: [a.id] }); load(); ctx.refreshAlerts(); }
            catch (err) { toast(err.message, "error"); }
          }
        }, "Mark read"));
      }
      actions.append(el("a", { class: "btn btn-sm", href: a.dossier_url ?? `#/issuer/${encodeURIComponent(a.ticker)}` }, "Open"));
      rows.append(el("div", { class: "row-item", style: a.read_at ? { opacity: "0.55" } : {} },
        el("div", {},
          el("div", { class: "mono small" }, a.ticker, " · ", a.level, a.amends_accession ? " · amends" : "", a.read_at ? " · read" : ""),
          el("div", { style: { "margin-top": "4px" } }, a.title),
          el("div", { class: "row-sub" }, a.body),
          el("div", { class: "row-sub" }, fmt.stamp(a.created_at))),
        actions));
    }
    mount(list, rows);
  }

  load().catch((err) => mount(list, empty("Alerts failed", err.message)));
  return el("div", {}, head, el("div", { class: "filterbar" }, el("span", { class: "spacer", style: { flex: 1 } }), markAll), list);
}

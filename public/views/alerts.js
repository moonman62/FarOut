import { api } from "../api.js";
import { el, mount, empty, fmt, toast, dataTable, detailBlock, tier } from "../ui.js";

export async function renderAlerts(ctx) {
  const list = el("div", {}, el("div", { class: "skeleton" }));
  const markAll = el("button", {
    class: "text-toggle", type: "button",
    onclick: async () => {
      try { await api.readAlerts({ all: true }); toast("All alerts read"); load(); ctx.refreshAlerts(); }
      catch (err) { toast(err.message, "error"); }
    }
  }, "mark all read");

  async function load() {
    const data = await api.alerts();
    ctx.setCount(`${data.items.length} alerts`);
    mount(list);
    if (!data.items.length) return mount(list, empty("No alerts", "Track an issuer to start receiving them."));
    mount(list, dataTable("Watchlist alerts", [
      { label: "when" },
      { label: "ticker" },
      { label: "level" },
      { label: "alert" },
      { label: "state" },
      { label: "action" }
    ], data.items.map((alert) => {
      const actions = el("div", { class: "actions inline" });
      if (alert.source_url) actions.append(el("a", { class: "act", href: alert.source_url, target: "_blank", rel: "noopener" }, "filing"));
      if (!alert.read_at) {
        actions.append(el("button", {
          class: "toggle", type: "button",
          onclick: async () => {
            try { await api.readAlerts({ ids: [alert.id] }); load(); ctx.refreshAlerts(); }
            catch (err) { toast(err.message, "error"); }
          }
        }, "mark read"));
      }
      actions.append(el("a", { class: "act", href: alert.dossier_url ?? `#/company/${encodeURIComponent(alert.ticker)}` }, "open"));
      return {
        className: alert.read_at ? "row-read" : null,
        cells: [
          el("span", { class: "sub" }, fmt.stamp(alert.created_at)),
          el("a", { class: "tick", href: alert.dossier_url ?? `#/company/${encodeURIComponent(alert.ticker)}` }, alert.ticker),
          tier(alert.level),
          alert.title,
          alert.read_at ? "read" : "unread",
          actions
        ],
        detail: detailBlock(
          el("div", {}, alert.body),
          el("div", {}, alert.amends_accession ? `amends ${alert.amends_accession}` : "original filing"))
      };
    })));
  }

  load().catch((err) => mount(list, empty("Alerts failed", err.message)));
  return el("div", {},
    el("div", { class: "filters" }, markAll),
    list);
}

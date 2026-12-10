import { api } from "../api.js";
import { el, mount, empty, fmt, toast, dataTable, detailBlock, pageHead } from "../ui.js";

export async function renderAlerts(ctx) {
  const head = pageHead({
    eyebrow: "Watchlist events",
    title: "What changed.",
    standfirst: "Alerts are generated when a tracked issuer receives a high-strength signal. Severity follows the signal, not the price."
  });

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
    mount(list, dataTable("Watchlist alerts", [
      { label: "When" },
      { label: "Ticker" },
      { label: "Level" },
      { label: "Alert" },
      { label: "State" },
      { label: "Actions" }
    ], data.items.map((a) => {
      const actions = el("div", { class: "actions" });
      if (a.source_url) actions.append(el("a", { href: a.source_url, target: "_blank", rel: "noopener" }, "Filing"));
      if (!a.read_at) {
        actions.append(el("button", {
          class: "expand", type: "button",
          onclick: async () => {
            try { await api.readAlerts({ ids: [a.id] }); load(); ctx.refreshAlerts(); }
            catch (err) { toast(err.message, "error"); }
          }
        }, "Mark read"));
      }
      actions.append(el("a", { href: a.dossier_url ?? `#/issuer/${encodeURIComponent(a.ticker)}` }, "Open"));
      return {
        className: a.read_at ? "row-read" : null,
        cells: [
          el("span", { class: "sub" }, fmt.stamp(a.created_at)),
          el("a", { class: "ticker", href: a.dossier_url ?? `#/issuer/${encodeURIComponent(a.ticker)}` }, a.ticker),
          a.level,
          a.title,
          a.read_at ? "read" : "unread",
          actions
        ],
        detail: detailBlock(
          el("div", {}, a.body),
          el("div", {}, a.amends_accession ? `amends ${a.amends_accession}` : "original filing"))
      };
    })));
  }

  load().catch((err) => mount(list, empty("Alerts failed", err.message)));
  return el("div", {}, head,
    el("div", { class: "filters" }, el("span", { class: "spacer" }), markAll),
    list);
}

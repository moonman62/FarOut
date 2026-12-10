import { api } from "../api.js";
import { el, mount, empty, liveEmpty, aix, tier, arrow, toast, dataTable, detailBlock } from "../ui.js";

export async function renderWatchlist(ctx) {
  const list = el("div", {}, el("div", { class: "skeleton" }));

  async function load() {
    const data = await api.watchlist();
    ctx.setCount(`${data.items.length} watched`);
    mount(list);
    if (!data.items.length) {
      return mount(list, ctx.meta.empty
        ? liveEmpty(ctx.meta, "Nothing to watch yet")
        : empty("Nothing tracked yet", "Open a dossier and use watch.",
          el("a", { class: "act", href: "#/opportunities" }, "Browse the tape")));
    }
    mount(list, dataTable("Watchlist", [
      { label: "ticker" },
      { label: "issuer" },
      { label: "AIX", class: "num" },
      { label: "tier" },
      { label: "direction" },
      { label: "note" },
      { label: "action" }
    ], data.items.map((item) => ({
      cells: [
        el("a", { class: "tick", href: `#/issuer/${encodeURIComponent(item.ticker)}` }, item.ticker),
        item.name,
        aix(item.aix, item.tier),
        tier(item.tier),
        arrow(item.direction),
        item.note ?? "—",
        el("button", {
          class: "toggle", type: "button",
          onclick: async () => {
            try { await api.unwatch(item.ticker); toast(`${item.ticker} removed`); load(); ctx.refreshAlerts(); }
            catch (err) { toast(err.message, "error"); }
          }
        }, "remove")
      ],
      detail: detailBlock(
        el("div", {}, item.name, " · ", item.sector, " · confidence ", `${Math.round(item.confidence * 100)}%`),
        ...(item.reasons ?? []).map((reason) => el("div", {}, reason)))
    }))));
  }

  load().catch((err) => mount(list, empty("Watchlist failed", err.message)));
  return el("div", {}, list);
}

import { api } from "../api.js";
import { el, mount, empty, liveEmpty, aixMark, tierLabel, dirLabel, toast, dataTable, detailBlock, pageHead } from "../ui.js";

export async function renderWatchlist(ctx) {
  const head = pageHead({
    eyebrow: "Tracked names",
    title: "Your watchlist.",
    standfirst: "Locally tracked issuers. New high-strength signals create alerts. Scores refresh on every load because they are computed, never stored."
  });

  const list = el("div", {}, el("div", { class: "skeleton", style: { height: "90px" } }));

  async function load() {
    const data = await api.watchlist();
    mount(list);
    if (!data.items.length) {
      return mount(list, ctx.meta.empty
        ? liveEmpty(ctx.meta, "Nothing to watch yet")
        : empty("Nothing tracked yet", "Open an opportunity and use “Track issuer”.",
          el("a", { class: "btn", href: "#/opportunities" }, "Browse opportunities")));
    }
    mount(list, dataTable("Watchlist", [
      { label: "Ticker" },
      { label: "Issuer" },
      { label: "AIX", numeric: true },
      { label: "Tier" },
      { label: "Direction" },
      { label: "Note" },
      { label: "Actions" }
    ], data.items.map((item) => ({
      cells: [
        el("a", { class: "ticker", href: `#/issuer/${encodeURIComponent(item.ticker)}` }, item.ticker),
        item.name,
        aixMark(item.aix, item.tier),
        tierLabel(item.tier),
        dirLabel(item.direction),
        item.note ?? "—",
        el("button", {
          class: "expand", type: "button",
          onclick: async () => {
            try { await api.unwatch(item.ticker); toast(`${item.ticker} removed`); load(); ctx.refreshAlerts(); }
            catch (err) { toast(err.message, "error"); }
          }
        }, "Remove")
      ],
      detail: detailBlock(
        el("div", {}, item.name, " · ", item.sector, " · confidence ", `${Math.round(item.confidence * 100)}%`),
        ...(item.reasons ?? []).map((reason) => el("div", {}, reason)))
    }))));
  }

  load().catch((err) => mount(list, empty("Watchlist failed", err.message)));
  return el("div", {}, head, list);
}

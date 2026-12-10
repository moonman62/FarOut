import { api } from "../api.js";
import { el, mount, empty, liveEmpty, aixDial, tierBadge, dirChip, toast } from "../ui.js";

export async function renderWatchlist(ctx) {
  const head = el("div", { class: "page-head" },
    el("div", {},
      el("p", { class: "eyebrow" }, "Tracked names"),
      el("h1", { class: "display" }, "Your watchlist."),
      el("p", { class: "lede" }, "Locally tracked issuers. New high-strength signals create alerts. Scores refresh on every load because they are computed, never stored."))
  );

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
    const rows = el("div", { class: "list" });
    for (const item of data.items) {
      rows.append(el("div", { class: "row-item" },
        el("div", { style: { display: "flex", gap: "12px", "align-items": "center" } },
          aixDial(item.aix, item.tier, 42),
          el("div", {},
            el("a", { class: "mono", href: `#/issuer/${encodeURIComponent(item.ticker)}` }, item.ticker, " ", tierBadge(item.tier)),
            el("div", { class: "row-sub" }, item.name, " · ", dirChip(item.direction), item.note ? ` · ${item.note}` : ""))),
        el("div", { style: { display: "flex", gap: "8px", "align-items": "center" } },
          el("span", { class: "mono small faint" }, "AIX ", item.aix),
          el("button", {
            class: "btn btn-ghost btn-sm", type: "button",
            onclick: async () => {
              try { await api.unwatch(item.ticker); toast(`${item.ticker} removed`); load(); ctx.refreshAlerts(); }
              catch (err) { toast(err.message, "error"); }
            }
          }, "Remove"))
      ));
    }
    mount(list, rows);
  }

  load().catch((err) => mount(list, empty("Watchlist failed", err.message)));
  return el("div", {}, head, list);
}

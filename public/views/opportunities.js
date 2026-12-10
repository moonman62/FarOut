import { api } from "../api.js";
import { el, mount, aixDial, tierBadge, dirChip, chip, fmt, skeletonCards, empty, liveEmpty, toast } from "../ui.js";

export async function renderOpportunities(ctx) {
  const { query } = ctx;
  const state = {
    lens: query.lens ?? "",
    tier: query.tier ?? "",
    direction: query.direction ?? "",
    sort: query.sort ?? "aix",
    q: query.q ?? "",
    limit: 25
  };

  const head = el("div", { class: "page-head" },
    el("div", {},
      el("p", { class: "eyebrow" }, "Ranked by unexploited asymmetry"),
      el("h1", { class: "display" }, "Where the room is still wrong."),
      el("p", { class: "lede" }, "Issuers with sourced informed activity that has not become consensus. AIX weighs actor reliability, disclosure lag, corroboration, crowding and remaining edge.")),
    el("div", { class: "head-meta" }, el("div", {}, "methodology ", ctx.meta.methodology_version), el("div", {}, "universe ", ctx.meta.counts.issuers, " issuers"))
  );

  const lensSeg = el("div", { class: "seg", role: "group", "aria-label": "Filter by lens" },
    [["", "All"], ...ctx.meta.lenses.map((l) => [l.id, l.label])].map(([value, label]) =>
      el("button", { type: "button", "aria-pressed": String(state.lens === value), dataset: { lens: value }, onclick: () => set("lens", value) }, label)));

  const tierSel = el("select", { class: "select", "aria-label": "Filter by tier" },
    [["", "All tiers"], ["critical", "Critical"], ["high", "High"], ["watch", "Watch"], ["ambient", "Ambient"]]
      .map(([v, l]) => el("option", { value: v, selected: state.tier === v }, l)));
  tierSel.addEventListener("change", () => set("tier", tierSel.value));

  const dirSel = el("select", { class: "select", "aria-label": "Filter by direction" },
    [["", "Both directions"], ["bullish", "Bullish"], ["bearish", "Bearish"]]
      .map(([v, l]) => el("option", { value: v, selected: state.direction === v }, l)));
  dirSel.addEventListener("change", () => set("direction", dirSel.value));

  const sortSel = el("select", { class: "select", "aria-label": "Sort" },
    [["aix", "Sort: AIX"], ["freshness", "Sort: freshness"], ["lag", "Sort: disclosure lag"]]
      .map(([v, l]) => el("option", { value: v, selected: state.sort === v }, l)));
  sortSel.addEventListener("change", () => set("sort", sortSel.value));

  const clearBtn = el("button", { class: "btn btn-ghost btn-sm", type: "button", onclick: () => { location.hash = "#/opportunities"; } }, "Reset");
  const countNote = el("span", { class: "count-note" }, "");

  const searchNote = state.q ? chip(`search “${state.q}”`, "warn") : null;
  const filters = el("div", { class: "filterbar" }, el("label", {}, "Lens"), lensSeg, tierSel, dirSel, sortSel, searchNote, clearBtn, countNote);

  const grid = el("div", { class: "opp-grid grid" }, skeletonCards(6));
  const more = el("div", { style: { "margin-top": "18px" } });

  function set(key, value) {
    const params = new URLSearchParams(state);
    Object.keys(state).forEach((k) => params.delete(k));
    const next = { ...state, [key]: value, limit: 25 };
    const usp = new URLSearchParams();
    for (const [k, v] of Object.entries(next)) if (v && k !== "limit" && k !== "sort") usp.set(k, v);
    if (next.sort !== "aix") usp.set("sort", next.sort);
    location.hash = `#/opportunities${usp.toString() ? `?${usp}` : ""}`;
  }

  async function load() {
    const data = await api.opportunities({ lens: state.lens, tier: state.tier, direction: state.direction, sort: state.sort, q: state.q, limit: state.limit });
    countNote.textContent = `${data.total} ranked`;
    mount(grid);
    if (!data.items.length) {
      mount(grid, ctx.meta.empty
        ? liveEmpty(ctx.meta)
        : empty("Nothing matches", "Loosen a filter or clear the search."));
      mount(more);
      return;
    }
    for (const item of data.items) grid.append(card(item));
    mount(more, state.limit < data.total
      ? el("button", { class: "btn", type: "button", onclick: () => { state.limit += 25; load(); } }, `Load ${Math.min(25, data.total - state.limit)} more`)
      : null);
  }

  function card(item) {
    const reason = item.reasons?.[0] ?? "";
    const watchBtn = el("button", {
      class: "btn btn-ghost btn-sm", type: "button", "aria-pressed": String(item.watched),
      onclick: async (e) => {
        e.preventDefault();
        try {
          if (item.watched) await api.unwatch(item.ticker);
          else await api.watch(item.ticker);
          item.watched = !item.watched;
          watchBtn.textContent = item.watched ? "Tracking" : "Track";
          watchBtn.setAttribute("aria-pressed", String(item.watched));
          toast(item.watched ? `${item.ticker} added to watchlist` : `${item.ticker} removed`);
          ctx.refreshAlerts();
        } catch (err) { toast(err.message, "error"); }
      }
    }, item.watched ? "Tracking" : "Track");

    return el("article", { class: "card opp", dataset: { tier: item.tier } },
      el("div", { class: "opp-head" },
        aixDial(item.aix, item.tier, 54),
        el("div", { style: { flex: "1", "min-width": 0 } },
          el("div", { style: { display: "flex", gap: "8px", "align-items": "center", "flex-wrap": "wrap" } },
            el("a", { class: "ticker-link", href: `#/issuer/${encodeURIComponent(item.ticker)}` }, item.ticker),
            tierBadge(item.tier), dirChip(item.direction)),
          el("div", { class: "issuer-sub" }, item.name, " · ", item.sector))),
      el("p", { class: "opp-title" }, item.top_signal ?? "No current signal"),
      el("p", { class: "opp-reason" }, reason),
      el("div", { class: "opp-foot" },
        item.lenses.map((l) => chip(ctx.meta.lenses.find((m) => m.id === l)?.label ?? l)),
        Math.abs(item.priced_since) >= 0.005
          ? chip(item.priced_since > 0 ? `already ${fmt.pct(item.priced_since)}` : `${fmt.pct(item.priced_since)} drift`, item.priced_since > 0 ? "warn" : "")
          : null,
        el("span", { class: "time" }, `${Math.round(item.confidence * 100)}% conf · ${item.signal_count} sig`),
        watchBtn)
    );
  }

  const view = el("div", {}, head, filters, grid, more);
  load().catch((err) => mount(grid, empty("Could not load", err.message, el("button", { class: "btn", onclick: load }, "Retry"))));
  return view;
}

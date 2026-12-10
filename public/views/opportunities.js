import { api } from "../api.js";
import {
  el, mount, aixMark, tierLabel, dirLabel, fmt, dataTable, skeletonRows,
  pageHead, empty, liveEmpty, toast
} from "../ui.js";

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

  const head = pageHead({
    eyebrow: "Ranked by unexploited asymmetry",
    title: "Where the room is still wrong.",
    standfirst: "Issuers with sourced informed activity that has not become consensus. AIX weighs actor reliability, disclosure lag, corroboration, crowding and remaining edge."
  });

  const lensToggles = el("div", { class: "filters", role: "group", "aria-label": "Filter by lens" },
    el("span", { class: "filter-label" }, "Lens"),
    [["", "All"], ...ctx.meta.lenses.map((l) => [l.id, l.label])].map(([value, label]) =>
      el("button", {
        class: "text-toggle", type: "button", "aria-pressed": String(state.lens === value),
        dataset: { lens: value }, onclick: () => set("lens", value)
      }, label)));

  const tierSel = el("select", { class: "select-plain", "aria-label": "Filter by tier" },
    [["", "All tiers"], ["critical", "Critical"], ["high", "High"], ["watch", "Watch"], ["ambient", "Ambient"]]
      .map(([v, l]) => el("option", { value: v, selected: state.tier === v }, l)));
  tierSel.addEventListener("change", () => set("tier", tierSel.value));

  const dirSel = el("select", { class: "select-plain", "aria-label": "Filter by direction" },
    [["", "Both directions"], ["bullish", "Bullish"], ["bearish", "Bearish"]]
      .map(([v, l]) => el("option", { value: v, selected: state.direction === v }, l)));
  dirSel.addEventListener("change", () => set("direction", dirSel.value));

  const sortSel = el("select", { class: "select-plain", "aria-label": "Sort" },
    [["aix", "Sort: AIX"], ["freshness", "Sort: freshness"], ["lag", "Sort: disclosure lag"]]
      .map(([v, l]) => el("option", { value: v, selected: state.sort === v }, l)));
  sortSel.addEventListener("change", () => set("sort", sortSel.value));

  const clearBtn = el("button", { class: "text-toggle", type: "button", onclick: () => { location.hash = "#/opportunities"; } }, "Reset");
  const countNote = el("span", { class: "count-note" }, "");
  const searchNote = state.q ? el("span", { class: "sub" }, `search “${state.q}”`) : null;

  const filters = el("div", { class: "filters" },
    el("span", { class: "filter-label" }, "Tier"), tierSel,
    el("span", { class: "filter-label" }, "Direction"), dirSel,
    sortSel, searchNote, clearBtn, countNote);

  const memos = el("div", { class: "memos" });
  const grid = el("div", {}, skeletonRows(6));
  const more = el("div", { style: { "margin-top": "18px" } });

  function set(key, value) {
    const next = { ...state, [key]: value, limit: 25 };
    const usp = new URLSearchParams();
    for (const [k, v] of Object.entries(next)) if (v && k !== "limit" && k !== "sort") usp.set(k, v);
    if (next.sort !== "aix") usp.set("sort", next.sort);
    location.hash = `#/opportunities${usp.toString() ? `?${usp}` : ""}`;
  }

  async function load() {
    const data = await api.opportunities({
      lens: state.lens, tier: state.tier, direction: state.direction,
      sort: state.sort, q: state.q, limit: state.limit
    });
    countNote.textContent = `${data.total} ranked`;
    mount(grid);
    mount(memos);
    if (!data.items.length) {
      mount(grid, ctx.meta.empty
        ? liveEmpty(ctx.meta)
        : empty("Nothing matches", "Loosen a filter or clear the search."));
      mount(more);
      return;
    }
    data.items.slice(0, 3).forEach((item, i) => memos.append(memo(item, i + 1)));
    mount(grid, dataTable("Ranked issuers", [
      { label: "Rank" },
      { label: "AIX", numeric: true },
      { label: "Ticker" },
      { label: "Issuer" },
      { label: "Signal" },
      { label: "Tier" },
      { label: "Direction" },
      { label: "Lenses" },
      { label: "Drift", numeric: true },
      { label: "Conf", numeric: true },
      { label: "Signals", numeric: true },
      { label: "Watch" }
    ], data.items.map((item, i) => ({
      cells: [
        el("span", { class: "rank" }, String(i + 1).padStart(2, "0")),
        aixMark(item.aix, item.tier),
        el("a", { class: "ticker", href: `#/issuer/${encodeURIComponent(item.ticker)}` }, item.ticker),
        el("div", {}, item.name, el("div", { class: "sub" }, item.sector)),
        el("div", {}, item.top_signal ?? "No current signal",
          item.reasons?.[0] ? el("div", { class: "sub" }, item.reasons[0]) : null),
        tierLabel(item.tier),
        dirLabel(item.direction),
        item.lenses.map((l) => ctx.meta.lenses.find((m) => m.id === l)?.label ?? l).join(" · "),
        Math.abs(item.priced_since) >= 0.005
          ? el("span", { class: item.priced_since > 0 ? "positive" : "negative" }, fmt.pct(item.priced_since))
          : "—",
        `${Math.round(item.confidence * 100)}%`,
        String(item.signal_count),
        watchButton(item)
      ]
    }))));
    mount(more, state.limit < data.total
      ? el("button", { class: "btn", type: "button", onclick: () => { state.limit += 25; load(); } }, `Load ${Math.min(25, data.total - state.limit)} more`)
      : null);
  }

  function memo(item, rank) {
    return el("article", { class: "memo" },
      el("div", { class: "memo-rank", "aria-hidden": "true" }, String(rank)),
      el("div", { class: "memo-body" },
        el("div", { class: "memo-head" },
          el("a", { class: "ticker", href: `#/issuer/${encodeURIComponent(item.ticker)}` }, item.ticker),
          tierLabel(item.tier), dirLabel(item.direction)),
        el("h2", { class: "memo-headline" },
          el("a", { href: `#/issuer/${encodeURIComponent(item.ticker)}` }, item.top_signal ?? item.name)),
        el("p", { class: "memo-facts" },
          `${item.name} · ${item.sector} · ${Math.round(item.confidence * 100)}% conf · ${item.signal_count} sig`),
        item.reasons?.[0] ? el("p", { class: "memo-reason" }, item.reasons[0]) : null),
      aixMark(item.aix, item.tier)
    );
  }

  function watchButton(item) {
    const btn = el("button", {
      class: "expand", type: "button", "aria-pressed": String(item.watched),
      onclick: async (e) => {
        e.preventDefault();
        try {
          if (item.watched) await api.unwatch(item.ticker);
          else await api.watch(item.ticker);
          item.watched = !item.watched;
          btn.textContent = item.watched ? "Tracking" : "Track";
          btn.setAttribute("aria-pressed", String(item.watched));
          toast(item.watched ? `${item.ticker} added to watchlist` : `${item.ticker} removed`);
          ctx.refreshAlerts();
        } catch (err) { toast(err.message, "error"); }
      }
    }, item.watched ? "Tracking" : "Track");
    return btn;
  }

  load().catch((err) => mount(grid, empty("Could not load", err.message, el("button", { class: "btn", onclick: load }, "Retry"))));
  const view = el("div", {}, head, lensToggles, filters, memos, grid, more);
  return view;
}

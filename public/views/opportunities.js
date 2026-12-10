import { api } from "../api.js";
import { el, mount, fmt, axis, aix, arrow, drift, tableHead, skeletonRows, empty, liveEmpty, toast } from "../ui.js";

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

  const lensGroup = el("div", { class: "lens-group", role: "group", "aria-label": "Filter by lens" },
    [["", "all"], ...ctx.meta.lenses.map((l) => [l.id, l.label])].map(([value, text]) =>
      el("button", {
        class: "text-toggle", type: "button", "aria-pressed": String(state.lens === value),
        dataset: { lens: value }, onclick: () => set("lens", value)
      }, text)));

  const tierSel = el("select", { class: "select-plain", "aria-label": "Filter by tier" },
    [["", "all tiers"], ["critical", "critical"], ["high", "high"], ["watch", "watch"], ["ambient", "ambient"]]
      .map(([v, t]) => el("option", { value: v, selected: state.tier === v }, t)));
  tierSel.addEventListener("change", () => set("tier", tierSel.value));

  const dirSel = el("select", { class: "select-plain", "aria-label": "Filter by direction" },
    [["", "both directions"], ["bullish", "bullish"], ["bearish", "bearish"]]
      .map(([v, t]) => el("option", { value: v, selected: state.direction === v }, t)));
  dirSel.addEventListener("change", () => set("direction", dirSel.value));

  const sortSel = el("select", { class: "select-plain", "aria-label": "Sort" },
    [["aix", "AIX"], ["freshness", "freshness"], ["lag", "lag"]]
      .map(([v, t]) => el("option", { value: v, selected: state.sort === v }, `sort ${t}`)));
  sortSel.addEventListener("change", () => set("sort", sortSel.value));

  const filters = el("div", { class: "filters" },
    lensGroup, tierSel, dirSel, sortSel,
    state.q ? el("span", { class: "search-note" }, `q “${state.q}”`) : null,
    el("button", { class: "text-toggle", type: "button", onclick: () => { location.hash = "#/opportunities"; } }, "reset"));

  const tableSlot = el("div", {}, skeletonRows(6));
  const more = el("div", { class: "more" });

  function set(key, value) {
    const next = { ...state, [key]: value, limit: 25 };
    const usp = new URLSearchParams();
    for (const [k, v] of Object.entries(next)) if (v && k !== "limit" && k !== "sort") usp.set(k, v);
    if (next.sort !== "aix") usp.set("sort", next.sort);
    location.hash = `#/opportunities${usp.toString() ? `?${usp}` : ""}`;
  }

  const axisHead = el("span", {},
    el("span", { class: "axis-head" },
      el("span", {}, "informed"), el("span", {}, "accepted"), el("span", {}, "now")),
    el("span", { class: "axis-cap" }, "days public"));

  async function load() {
    const data = await api.opportunities({
      lens: state.lens, tier: state.tier, direction: state.direction,
      sort: state.sort, q: state.q, limit: state.limit
    });
    ctx.setCount(`${data.total} ranked`);
    if (!data.items.length) {
      mount(tableSlot, ctx.meta.empty
        ? liveEmpty(ctx.meta)
        : empty("Nothing matches", "Loosen a filter or clear the search."));
      mount(more);
      return;
    }

    const table = el("table", { class: "table tape" },
      el("caption", { class: "visually-hidden" }, "Ranked issuers"),
      tableHead([
        { label: "", node: el("span", { class: "visually-hidden" }, "rank") },
        { label: "issuer and filing" },
        { label: "days public", class: "axis-col", node: axisHead },
        { label: "AIX", class: "score" },
        { label: "drift", class: "facts" }
      ]),
      el("tbody", {}, data.items.map((item, i) => {
        const lag = item.components?.lag_days ?? 0;
        return el("tr", {},
          el("td", { class: "rank" }, String(i + 1).padStart(2, "0")),
          el("td", { class: "issuer", "data-label": "issuer and filing" },
            el("a", { class: "tick", href: `#/issuer/${encodeURIComponent(item.ticker)}` }, item.ticker),
            el("div", {}, el("a", { class: "issuer-name", href: `#/issuer/${encodeURIComponent(item.ticker)}` }, item.name)),
            el("div", { class: "signal", title: item.top_signal ?? "No current signal" }, item.top_signal ?? "No current signal"),
            el("div", { class: "ev" },
              `${item.signal_count} filing${item.signal_count === 1 ? "" : "s"} · `,
              watchButton(item))),
          el("td", { class: "lat", "data-label": "days public" }, axis(lag)),
          el("td", { class: "score", "data-label": "AIX" }, aix(item.aix, item.tier)),
          el("td", { class: "facts", "data-label": "drift" },
            arrow(item.direction), drift(item.priced_since, item.direction)));
      })));

    mount(tableSlot, el("div", { class: "table-wrap" }, table));
    mount(more, state.limit < data.total
      ? el("button", { class: "act", type: "button", onclick: () => { state.limit += 25; load(); } },
        `load ${Math.min(25, data.total - state.limit)} more`)
      : null);
  }

  function watchButton(item) {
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

  load().catch((err) => mount(tableSlot, empty("Could not load", err.message,
    el("button", { class: "act", onclick: load }, "Retry"))));

  return el("div", {}, filters, tableSlot, more);
}

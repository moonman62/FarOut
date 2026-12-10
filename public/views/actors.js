import { api } from "../api.js";
import { el, mount, empty, skeletonRows, dataTable, detailBlock, pageHead } from "../ui.js";

export async function renderActors(ctx) {
  const state = { kind: ctx.query.kind ?? "" };

  const head = pageHead({
    eyebrow: "Source reliability",
    title: "Who has been right.",
    standfirst: "Actor alpha weights every signal. Insiders, funds and committee-relevant politicians are ranked by seeded hit rate and sample size, not by fame."
  });

  const kindToggles = el("div", { class: "filters", role: "group", "aria-label": "Actor kind" },
    el("span", { class: "filter-label" }, "Kind"),
    [["", "All"], ["insider", "Insiders"], ["fund", "Funds"], ["politician", "Politicians"]].map(([v, l]) =>
      el("button", {
        class: "text-toggle", type: "button", "aria-pressed": String(state.kind === v),
        onclick: () => { state.kind = v; location.hash = `#/actors${v ? `?kind=${v}` : ""}`; }
      }, l)),
    el("span", { class: "count-note" }, "α = seeded reliability, qualified by n"));

  const list = el("div", {}, skeletonRows(6));

  async function load() {
    const data = await api.actors({ kind: state.kind, sort: "alpha", limit: 100 });
    mount(list);
    if (!data.items.length) return mount(list, empty("No actors", "Clear the filter."));
    mount(list, dataTable("Actors ranked by alpha", [
      { label: "Rank" },
      { label: "Actor" },
      { label: "Role" },
      { label: "Alpha", numeric: true },
      { label: "Hit rate", numeric: true },
      { label: "Sample", numeric: true },
      { label: "Signals", numeric: true }
    ], data.items.map((a, i) => ({
      cells: [
        el("span", { class: "rank" }, String(i + 1).padStart(2, "0")),
        el("a", { class: "ticker", href: `#/actor/${encodeURIComponent(a.id)}` }, a.name),
        el("div", {}, a.role, a.org ? el("div", { class: "sub" }, a.org) : null, a.committee ? el("div", { class: "sub" }, a.committee) : null),
        `α ${a.alpha.toFixed(2)}`,
        `${Math.round(a.hit_rate * 100)}%`,
        String(a.sample_size),
        String(a.signal_count)
      ],
      detail: detailBlock(
        el("div", {}, a.bio),
        el("div", {}, "kind ", a.kind, " · party ", a.party ?? "—", " · committee ", a.committee ?? "—", " · cohort hits ", `${a.cohort_hits}/${a.cohort_n}`))
    }))));
  }

  load().catch((err) => mount(list, empty("Actors failed", err.message)));
  return el("div", {}, head, kindToggles, list);
}

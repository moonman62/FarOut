import { api } from "../api.js";
import { el, mount, empty, skeletonRows, dataTable, detailBlock } from "../ui.js";

export async function renderActors(ctx) {
  const state = { kind: ctx.query.kind ?? "" };

  const kindToggles = el("div", { class: "filters", role: "group", "aria-label": "Actor kind" },
    [["", "all"], ["insider", "insiders"], ["fund", "funds"], ["politician", "politicians"]].map(([v, t]) =>
      el("button", {
        class: "text-toggle", type: "button", "aria-pressed": String(state.kind === v),
        onclick: () => { state.kind = v; location.hash = `#/people${v ? `?kind=${v}` : ""}`; }
      }, t)));

  const list = el("div", {}, skeletonRows(6));

  async function load() {
    const data = await api.actors({ kind: state.kind, sort: "alpha", limit: 100 });
    ctx.setCount(`${data.items.length} actors`);
    mount(list);
    if (!data.items.length) return mount(list, empty("No actors", "Clear the filter."));
    mount(list, dataTable("Actors ranked by alpha", [
      { label: "rank" },
      { label: "actor" },
      { label: "role" },
      { label: "alpha", class: "num" },
      { label: "hit rate", class: "num" },
      { label: "sample", class: "num" },
      { label: "signals", class: "num" }
    ], data.items.map((actor, i) => ({
      cells: [
        el("span", { class: "rank" }, String(i + 1).padStart(2, "0")),
        el("a", { class: "actor-name", href: `#/person/${encodeURIComponent(actor.id)}` }, actor.name),
        el("div", {}, actor.role, actor.org ? el("div", { class: "sub" }, actor.org) : null,
          actor.committee ? el("div", { class: "sub" }, actor.committee) : null,
          actor.status === "unresolved" ? el("div", { class: "sub unresolved" }, "unresolved filer") : null),
        `α ${actor.alpha.toFixed(2)}`,
        `${Math.round(actor.hit_rate * 100)}%`,
        String(actor.sample_size),
        String(actor.signal_count)
      ],
      detail: detailBlock(
        el("div", {}, actor.bio),
        el("div", {}, "kind ", actor.kind, " · party ", actor.party ?? "—", " · committee ", actor.committee ?? "—",
          " · cohort hits ", `${actor.cohort_hits}/${actor.cohort_n}`))
    }))));
  }

  load().catch((err) => mount(list, empty("Actors failed", err.message)));
  return el("div", {}, kindToggles, list);
}

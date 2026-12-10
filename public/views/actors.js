import { api } from "../api.js";
import { el, mount, empty, skeletonCards, chip, fmt } from "../ui.js";

export async function renderActors(ctx) {
  const state = { kind: ctx.query.kind ?? "", sort: "alpha" };

  const head = el("div", { class: "page-head" },
    el("div", {},
      el("p", { class: "eyebrow" }, "Source reliability"),
      el("h1", { class: "display" }, "Who has been right."),
      el("p", { class: "lede" }, "Actor alpha weights every signal. Insiders, funds and committee-relevant politicians are ranked by seeded hit rate and sample size, not by fame."))
  );

  const kindSeg = el("div", { class: "seg", role: "group", "aria-label": "Actor kind" },
    [["", "All"], ["insider", "Insiders"], ["fund", "Funds"], ["politician", "Politicians"]].map(([v, l]) =>
      el("button", { type: "button", "aria-pressed": String(state.kind === v), onclick: () => { state.kind = v; location.hash = `#/actors${v ? `?kind=${v}` : ""}`; } }, l)));

  const list = el("div", { class: "list" }, skeletonCards(1));
  const note = el("p", { class: "small faint" }, "α = seeded historical reliability (0–1). Sample size qualifies it.");

  async function load() {
    const data = await api.actors({ kind: state.kind, sort: "alpha", limit: 100 });
    mount(list);
    if (!data.items.length) return mount(list, empty("No actors", "Clear the filter."));
    data.items.forEach((a, i) => list.append(el("div", { class: "row-item" },
      el("div", { class: "actor-cell" },
        el("span", { class: "rank" }, String(i + 1).padStart(2, "0")),
        el("span", { class: "avatar", "aria-hidden": "true" }, initials(a.name)),
        el("div", {},
          el("a", { class: "mono", href: `#/actor/${encodeURIComponent(a.id)}` }, a.name),
          el("div", { class: "row-sub" }, a.role, a.org ? ` · ${a.org}` : "", a.committee ? ` · ${a.committee}` : "")),
      ),
      el("div", { style: { display: "flex", gap: "14px", "align-items": "center" } },
        el("div", { style: { "text-align": "right" } },
          el("div", { class: "alpha" }, `α ${a.alpha.toFixed(2)}`),
          el("div", { class: "row-sub" }, `${Math.round(a.hit_rate * 100)}% hit · n=${a.sample_size}`)),
        chip(`${a.signal_count} sig`))
    )));
  }

  load().catch((err) => mount(list, empty("Actors failed", err.message)));
  return el("div", {}, head, el("div", { class: "filterbar" }, kindSeg, note), list);
}

function initials(name) {
  return name.replace(/^(Rep\.|Sen\.)\s*/, "").split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
}

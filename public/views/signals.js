import { api } from "../api.js";
import { el, mount, skeletonRows, empty, liveEmpty, pageHead } from "../ui.js";
import { signalTable } from "./signal-card.js";

export async function renderSignals(ctx) {
  const state = {
    lens: ctx.query.lens ?? "",
    kind: ctx.query.kind ?? "",
    direction: ctx.query.direction ?? "",
    min_strength: ctx.query.min_strength ?? "",
    limit: 30
  };

  const head = pageHead({
    eyebrow: "Raw feed",
    title: "Every sourced signal.",
    standfirst: "The observation layer under the index. Each row carries its actor, its lag and a link to the source artifact."
  });

  const lensSel = el("select", { class: "select-plain", "aria-label": "Lens" },
    [["", "All lenses"], ...ctx.meta.lenses.map((l) => [l.id, l.label])]
      .map(([v, l]) => el("option", { value: v, selected: state.lens === v }, l)));
  lensSel.addEventListener("change", () => { state.lens = lensSel.value; state.kind = ""; location.hash = hash(); });

  const kindSel = el("select", { class: "select-plain", "aria-label": "Signal kind" },
    [["", "All kinds"], ...ctx.meta.kinds.filter((k) => !state.lens || k.lens === state.lens).map((k) => [k.id, k.label])]
      .map(([v, l]) => el("option", { value: v, selected: state.kind === v }, l)));
  kindSel.addEventListener("change", () => { state.kind = kindSel.value; location.hash = hash(); });

  const dirSel = el("select", { class: "select-plain", "aria-label": "Direction" },
    [["", "All directions"], ["bullish", "Bullish"], ["bearish", "Bearish"], ["neutral", "Neutral"]]
      .map(([v, l]) => el("option", { value: v, selected: state.direction === v }, l)));
  dirSel.addEventListener("change", () => { state.direction = dirSel.value; location.hash = hash(); });

  const strengthSel = el("select", { class: "select-plain", "aria-label": "Minimum strength" },
    [["", "Any strength"], ["3", "Strength ≥ 3"], ["4", "Strength ≥ 4"], ["5", "Strength 5"]]
      .map(([v, l]) => el("option", { value: v, selected: state.min_strength === v }, l)));
  strengthSel.addEventListener("change", () => { state.min_strength = strengthSel.value; location.hash = hash(); });

  function hash() {
    const usp = new URLSearchParams();
    for (const [k, v] of Object.entries(state)) if (v && k !== "limit") usp.set(k, v);
    return `#/signals${usp.toString() ? `?${usp}` : ""}`;
  }

  const list = el("div", {}, skeletonRows(6));
  const more = el("div", { style: { "margin-top": "18px" } });

  async function load() {
    const data = await api.signals(state);
    mount(list);
    if (!data.items.length) {
      return mount(list, ctx.meta.empty
        ? liveEmpty(ctx.meta, "No live signals yet")
        : empty("No signals here", "Try a broader lens or lower the strength floor."));
    }
    mount(list, signalTable("Signal feed", data.items));
    mount(more, data.items.length === state.limit
      ? el("button", { class: "btn", onclick: () => { state.limit += 30; load(); } }, "Load more")
      : null);
  }

  load().catch((err) => mount(list, empty("Feed failed", err.message)));
  return el("div", {}, head,
    el("div", { class: "filters" },
      lensSel, kindSel, dirSel, strengthSel,
      el("span", { class: "count-note" }, `${ctx.meta.counts.signals} signals in universe`)),
    list, more);
}

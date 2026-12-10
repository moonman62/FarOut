import { api } from "../api.js";
import {
  el, mount, fmt, axis, skeletonRows, empty, liveEmpty, detailBlock
} from "../ui.js";

let provSeq = 0;

export async function renderSignals(ctx) {
  const state = {
    lens: ctx.query.lens ?? "",
    kind: ctx.query.kind ?? "",
    direction: ctx.query.direction ?? "",
    min_strength: ctx.query.min_strength ?? "",
    limit: 30
  };

  const lensSel = el("select", { class: "select-plain", "aria-label": "Lens" },
    [["", "all lenses"], ...ctx.meta.lenses.map((l) => [l.id, l.label])]
      .map(([v, t]) => el("option", { value: v, selected: state.lens === v }, t)));
  lensSel.addEventListener("change", () => { state.lens = lensSel.value; state.kind = ""; location.hash = hash(); });

  const kindSel = el("select", { class: "select-plain", "aria-label": "Signal kind" },
    [["", "all kinds"], ...ctx.meta.kinds.filter((k) => !state.lens || k.lens === state.lens).map((k) => [k.id, k.label])]
      .map(([v, t]) => el("option", { value: v, selected: state.kind === v }, t)));
  kindSel.addEventListener("change", () => { state.kind = kindSel.value; location.hash = hash(); });

  const dirSel = el("select", { class: "select-plain", "aria-label": "Direction" },
    [["", "all directions"], ["bullish", "bullish"], ["bearish", "bearish"], ["neutral", "neutral"]]
      .map(([v, t]) => el("option", { value: v, selected: state.direction === v }, t)));
  dirSel.addEventListener("change", () => { state.direction = dirSel.value; location.hash = hash(); });

  const strengthSel = el("select", { class: "select-plain", "aria-label": "Minimum strength" },
    [["", "any strength"], ["3", "≥ 3"], ["4", "≥ 4"], ["5", "5"]]
      .map(([v, t]) => el("option", { value: v, selected: state.min_strength === v }, t)));
  strengthSel.addEventListener("change", () => { state.min_strength = strengthSel.value; location.hash = hash(); });

  function hash() {
    const usp = new URLSearchParams();
    for (const [k, v] of Object.entries(state)) if (v && k !== "limit") usp.set(k, v);
    return `#/signals${usp.toString() ? `?${usp}` : ""}`;
  }

  const wire = el("div", {}, skeletonRows(6));
  const more = el("div", { class: "more" });

  async function load() {
    const data = await api.signals(state);
    ctx.setCount(`${data.items.length} signals`);
    if (!data.items.length) {
      mount(wire, ctx.meta.empty
        ? liveEmpty(ctx.meta, "No live signals yet")
        : empty("No signals here", "Try a broader lens or lower the strength floor."));
      mount(more);
      return;
    }

    const groups = new Map();
    for (const signal of data.items) {
      const day = fmt.dayKey(signal.observed_at);
      if (!groups.has(day)) groups.set(day, []);
      groups.get(day).push(signal);
    }

    mount(wire, el("div", { class: "wire" }, [...groups.entries()].map(([, signals]) =>
      el("section", { class: "day" },
        el("div", { class: "day-head" }, fmt.day(signals[0].observed_at)),
        el("div", {}, signals.map((signal) => wireRow(signal)))))));

    mount(more, data.items.length === state.limit
      ? el("button", { class: "act", onclick: () => { state.limit += 30; load(); } }, "load more")
      : null);
  }

  load().catch((err) => mount(wire, empty("Feed failed", err.message)));
  return el("div", {},
    el("div", { class: "filters" }, lensSel, kindSel, dirSel, strengthSel),
    wire, more);
}

function wireRow(signal) {
  const prov = el("div", { class: "prov", id: `prov-${++provSeq}`, hidden: true },
    detailBlock(
      el("div", {}, "source ", el("a", { href: signal.source_url, target: "_blank", rel: "noopener noreferrer" },
        signal.accession ?? signal.source_ref ?? signal.source_kind),
        signal.accession ? ` · ${signal.source_ref}` : ""),
      el("div", {}, `informed ${fmt.stamp(signal.informed_at)} · observed ${fmt.stamp(signal.observed_at)} · provenance ${Number(signal.provenance_quality).toFixed(2)}`),
      el("div", {}, "ticker ", el("a", { href: `#/issuer/${encodeURIComponent(signal.ticker)}` }, signal.ticker),
        signal.actor ? el("span", {}, " · actor ", el("a", { href: `#/actor/${encodeURIComponent(signal.actor.id)}` }, signal.actor.name)) : null),
      el("blockquote", { class: "excerpt" }, `“${signal.excerpt}”`),
      ...(signal.reasons ?? []).map((reason) => el("div", {}, reason))));

  const toggle = el("button", {
    class: "toggle", type: "button", "aria-expanded": "false", "aria-controls": prov.id
  }, "provenance");
  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(open));
    prov.hidden = !open;
  });

  return el("div", { class: "wire-row" },
    el("time", { datetime: signal.observed_at }, fmt.time(signal.observed_at)),
    el("div", {},
      el("div", { class: "name" },
        signal.actor ? el("a", { href: `#/actor/${encodeURIComponent(signal.actor.id)}` }, signal.actor.name) : "market"),
      el("div", { class: "role" }, signal.actor?.role ?? "structural"),
      el("div", { class: "title" }, signal.title),
      toggle),
    axis(signal.lag_days),
    el("div", { class: "ai" }, String(signal.strength), el("small", {}, "strength")),
    prov);
}

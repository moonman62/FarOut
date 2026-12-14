import { api } from "../api.js";
import {
  el, mount, fmt, axis, skeletonRows, empty, liveEmpty, detailBlock, acceptanceGroups, positioningMeta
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
  lensSel.addEventListener("change", () => { state.lens = lensSel.value; state.kind = ""; loadHealth(); location.hash = hash(); });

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
    return `#/latest${usp.toString() ? `?${usp}` : ""}`;
  }

  const wire = el("div", {}, skeletonRows(6));
  const more = el("div", { class: "more" });
  const health = el("div", { class: "source-health", "aria-label": "Positioning source health" });

  async function loadHealth() {
    if (state.lens !== "positioning") { mount(health); return; }
    try {
      const status = await api.ingestStatus();
      const lines = (status.sources ?? []).filter((source) =>
        source.source_id === "finra-short" || source.source_id === "occ-options");
      mount(health, el("span", { class: "sub" }, "source health"),
        lines.map((source) => el("span", { class: `health ${source.health}` },
          `${source.label ?? source.source_id} ${source.health}`)));
    } catch {
      mount(health, el("span", { class: "sub" }, "source health unavailable"));
    }
  }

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

    mount(wire, el("div", { class: "wire" }, acceptanceGroups(data.items).map((bucket) =>
      el("section", { class: "day" },
        el("div", { class: "day-head" }, fmt.day(`${bucket.day}T12:00:00Z`)),
        el("div", {}, bucket.groups.map((group) => group.signals.length > 1
          ? el("div", { class: "wire-group" },
              group.signals.map((signal) => wireRow(signal, { late: signal.kind === "late_disclosure" })))
          : wireRow(group.signals[0])))))));

    mount(more, data.items.length === state.limit
      ? el("button", { class: "act", onclick: () => { state.limit += 30; load(); } }, "load more")
      : null);
  }

  load().catch((err) => mount(wire, empty("Feed failed", err.message)));
  loadHealth();
  return el("div", {},
    el("div", { class: "filters" }, lensSel, kindSel, dirSel, strengthSel),
    health, wire, more);
}

function wireRow(signal, { late = false } = {}) {
  const prov = el("div", { class: "prov", id: `prov-${++provSeq}`, hidden: true },
    detailBlock(
      el("div", {}, "source ", el("a", { href: signal.source_url, target: "_blank", rel: "noopener noreferrer" },
        signal.source_ref ?? signal.accession ?? signal.source_kind),
        signal.source_id ? ` · ${signal.source_id}` : ""),
      el("div", {}, `informed ${fmt.stamp(signal.informed_at)} · observed ${fmt.stamp(signal.observed_at)} · provenance ${Number(signal.provenance_quality).toFixed(2)}`),
      el("div", {}, "ticker ", el("a", { href: `#/company/${encodeURIComponent(signal.ticker)}` }, signal.ticker),
        signal.actor ? el("span", {}, " · actor ", el("a", { href: `#/person/${encodeURIComponent(signal.actor.id)}` }, signal.actor.name)) : null),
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

  const fit = signal.components?.committee_fit;
  const congressional = signal.components?.strength_model === "band_midpoint";
  return el("div", { class: `wire-row${late ? " late-sibling" : ""}` },
    el("time", { datetime: signal.observed_at }, fmt.time(signal.observed_at)),
    el("div", {},
      el("div", { class: "name" },
        signal.actor ? el("a", { href: `#/person/${encodeURIComponent(signal.actor.id)}` }, signal.actor.name) : "market"),
      el("div", { class: "role" }, signal.actor?.role ?? "structural"),
      el("div", { class: "title" }, signal.title),
      el("div", { class: "wire-meta" },
        signal.relationship ? `${signal.relationship} owner` : null,
        congressional && fit === true ? el("span", { class: "fit" }, "committee fit") : null,
        congressional && fit === false ? el("span", { class: "nonfit" }, "non-fit") : null,
        signal.amount_low != null || signal.amount_high != null
          ? el("span", { class: "amount" }, fmt.amountBand(signal.amount_low, signal.amount_high))
          : null,
        late ? el("span", { class: "late" }, "late disclosure") : null,
        signal.lens === "positioning" ? positioningMeta(signal) : null),
      toggle),
    axis(signal.lag_days),
    el("div", { class: "ai" }, String(signal.components?.strength ?? signal.strength), el("small", {}, "strength")),
    prov);
}

import { api } from "../api.js";
import { el, empty, chip, sectionHead } from "../ui.js";
import { signalCard } from "./signal-card.js";

export async function renderActor(ctx) {
  let actor;
  try {
    actor = await api.actor(ctx.params.id);
  } catch (err) {
    return el("div", { class: "empty" }, el("b", {}, "No such actor"), el("p", {}, err.message), el("a", { class: "btn", href: "#/actors" }, "Back to actors"));
  }

  const head = el("div", { class: "page-head" },
    el("div", {},
      el("p", { class: "eyebrow" }, actor.kind, actor.committee ? ` · ${actor.committee}` : ""),
      el("h1", { class: "display" }, actor.name),
      el("p", { class: "lede" }, actor.bio)),
    el("div", { class: "head-meta" },
      el("div", {}, "alpha ", actor.alpha.toFixed(2)),
      el("div", {}, "hit rate ", Math.round(actor.hit_rate * 100), "%"),
      el("div", {}, "sample ", actor.sample_size))
  );

  return el("div", {}, head,
    el("div", { style: { display: "flex", gap: "6px", "margin": "14px 0" } }, chip(actor.role), actor.org ? chip(actor.org) : null),
    el("section", { class: "section" }, sectionHead(`Recent signals (${actor.signals.length})`, "20 most recent"),
      actor.signals.length ? actor.signals.map((s) => signalCard(s)) : empty("No signals", "This actor has no signals in the fixture.")));
}

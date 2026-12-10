import { api } from "../api.js";
import { el, empty } from "../ui.js";
import { signalTable } from "./signal-card.js";

export async function renderActor(ctx) {
  let actor;
  try {
    actor = await api.actor(ctx.params.id);
  } catch (err) {
    return empty("No such actor", err.message, el("a", { class: "act", href: "#/actors" }, "Back to actors"));
  }
  ctx.setCount(`${actor.signals.length} signals`);

  return el("div", {},
    el("div", { class: "poster actor-poster" },
      el("div", { class: "kicker" }, actor.kind,
        actor.committee ? ` / ${actor.committee}` : "",
        actor.org ? ` / ${actor.org}` : ""),
      el("h1", {}, actor.name),
      actor.bio ? el("p", { class: "detail" }, actor.bio) : null),
    el("dl", { class: "fields" },
      el("div", { class: "field" }, el("dt", {}, "alpha"), el("dd", {}, actor.alpha.toFixed(2))),
      el("div", { class: "field" }, el("dt", {}, "hit rate"), el("dd", {}, `${Math.round(actor.hit_rate * 100)}%`)),
      el("div", { class: "field" }, el("dt", {}, "sample"), el("dd", {}, String(actor.sample_size))),
      el("div", { class: "field" }, el("dt", {}, "role"), el("dd", {}, actor.role)),
      el("div", { class: "field" }, el("dt", {}, "party"), el("dd", {}, actor.party ?? "—")),
      el("div", { class: "field" }, el("dt", {}, "committee"), el("dd", {}, actor.committee ?? "—"))),
    el("section", { "aria-label": "Signals" },
      actor.signals.length
        ? signalTable(`Signals for ${actor.name}`, actor.signals)
        : empty("No signals", "This actor has no signals in the fixture.")));
}

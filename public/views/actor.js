import { api } from "../api.js";
import { el, empty, pageHead } from "../ui.js";
import { signalTable } from "./signal-card.js";

export async function renderActor(ctx) {
  let actor;
  try {
    actor = await api.actor(ctx.params.id);
  } catch (err) {
    return empty("No such actor", err.message, el("a", { class: "btn", href: "#/actors" }, "Back to actors"));
  }

  const head = pageHead({
    eyebrow: `${actor.kind}${actor.committee ? ` · ${actor.committee}` : ""}`,
    title: actor.name,
    standfirst: actor.bio,
    meta: `alpha ${actor.alpha.toFixed(2)} · hit rate ${Math.round(actor.hit_rate * 100)}% · sample ${actor.sample_size}${actor.org ? ` · ${actor.org}` : ""}`
  });

  return el("div", {}, head,
    el("section", { class: "section" },
      actor.signals.length
        ? signalTable(`Recent signals for ${actor.name}`, actor.signals)
        : empty("No signals", "This actor has no signals in the fixture.")));
}

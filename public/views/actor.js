import { api } from "../api.js";
import { el, empty, label, dataTable } from "../ui.js";
import { signalTable } from "./signal-card.js";

const RELATIONSHIPS = ["self", "spouse", "dependent", "joint"];

const REASONS = {
  unmatched: "no exact official match",
  ambiguous: "more than one official match",
  missing_filer: "no printed filer"
};

export async function renderActor(ctx) {
  let actor;
  try {
    actor = await api.actor(ctx.params.id);
  } catch (err) {
    return empty("No such actor", err.message, el("a", { class: "act", href: "#/people" }, "Back to actors"));
  }
  const unresolved = actor.status === "unresolved";
  const member = actor.kind === "politician";
  const mix = actor.relationship_mix ?? { self: 0, spouse: 0, dependent: 0, joint: 0, total: 0 };
  ctx.setCount(`${actor.signals.length} signals`);

  const kicker = member
    ? [actor.chamber ?? "member", actor.state, actor.district].filter(Boolean).join(" / ")
    : [actor.kind, actor.org].filter(Boolean).join(" / ");

  return el("div", {},
    el("div", { class: `poster actor-poster${unresolved ? " unresolved" : ""}` },
      el("div", { class: "kicker" }, kicker,
        actor.committees?.length ? ` / ${actor.committees.map((entry) => entry.name ?? entry.comcode).join(", ")}` : ""),
      el("h1", {}, actor.name),
      actor.bio ? el("p", { class: "detail" }, actor.bio) : null),

    unresolved
      ? el("section", { class: "unresolved-state", "aria-label": "Identity" },
          el("div", { class: "kicker" }, "unresolved filer"),
          el("p", {},
            `This filer has ${REASONS[actor.queue_reason] ?? actor.queue_reason ?? "no official identity"}. ` +
            "The rows stay in history and out of AIX until an operator matches them to the official member list."),
          el("a", { class: "act", href: actor.queue_url ?? "#/filings" }, "open the identity queue"))
      : null,

    el("dl", { class: "fields" },
      field("alpha", Number(actor.alpha ?? 0).toFixed(2)),
      field("hit rate", actor.hit_rate == null ? "—" : `${Math.round(actor.hit_rate * 100)}%`),
      field("sample", actor.sample_size == null ? "—" : String(actor.sample_size)),
      field("role", actor.role),
      field("party", actor.party ?? "—"),
      field("chamber", actor.chamber ?? "—"),
      field("state", actor.state ?? "—"),
      field("district", actor.district ?? "—")),

    member
      ? el("section", { "aria-label": "Committees" },
          label(`committees · ${actor.committees?.length ?? 0}`),
          actor.committees?.length
            ? dataTable(`Committees for ${actor.name}`, [
                { label: "committee" },
                { label: "code" },
                { label: "rank", class: "num" }
              ], actor.committees.map((entry) => ({
                cells: [entry.name ?? "—", entry.comcode ?? "—", entry.rank == null ? "—" : String(entry.rank)]
              })))
            : el("p", { class: "sub" }, unresolved
                ? "No official assignments until the queue is resolved."
                : "No official committee assignments."))
      : null,

    member
      ? el("section", { "aria-label": "Relationship mix" },
          label(`relationship mix · ${mix.total}`),
          dataTable("Owner relationship mix", [
            { label: "owner" },
            { label: "rows", class: "num" }
          ], RELATIONSHIPS.map((relationship) => ({
            cells: [relationship, String(mix[relationship] ?? 0)]
          }))))
      : null,

    el("section", { "aria-label": "Signals" },
      label(`recent trades · ${actor.signals.length}`),
      actor.signals.length
        ? signalTable(`Recent trades for ${actor.name}`, actor.signals)
        : empty("No signals", "This actor has no signals in the current window.")));
}

function field(term, value) {
  return el("div", { class: "field" }, el("dt", {}, term), el("dd", {}, value));
}

// The ranked tape, as one read. Both routes had grown the same preamble (meta, actors, groups, rank)
// and then asked for one title per row, so the shape lived twice and cost a query per row.

// Importing the registry registers every source's eligibility rule; scoring asks rules by name.
import "./sources/index.js";
import { allActorsWithEvidence, dataMeta, isWatched, issuerSignalGroups, topSignalTitles } from "./repo.js";
import { rankIssuers } from "./scoring.js";

/**
 * Rank the tape and page it. `apply` is the route's own filter set; `withTitle` attaches each row's top
 * signal in one batched lookup rather than one query per emitted row.
 */
export function rankedTape(db, { now = new Date(), limit = 25, offset = 0, apply = (rows) => rows, withTitle = false } = {}) {
  const data = dataMeta(db);
  const actors = allActorsWithEvidence(db);
  const ranked = apply(rankIssuers(
    issuerSignalGroups(db, { today: now.toISOString().slice(0, 10) }),
    actors,
    now,
    { version: data.methodology_version }
  ));

  const page = ranked.slice(offset, offset + limit);
  const titles = withTitle ? topSignalTitles(db, page.map((row) => row.issuer.ticker)) : new Map();
  return {
    data,
    total: ranked.length,
    rows: page.map(({ issuer, score }) => ({ issuer, score, title: titles.get(issuer.ticker) ?? null }))
  };
}

export function watchState(db) {
  return (ticker) => isWatched(db, ticker);
}

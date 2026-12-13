// A physical signal row. The maths lives in `physicals.js`; this shapes one derived fact into the
// row the source contract and the scorer expect. Strength is derived from the ratio, never authored,
// and every descriptor field rides along so scoring reads the row rather than a source id.

import { AIX2 } from "./config.js";
import { deriveStrength } from "./scoring.js";
import { sourceFields } from "./sources/contract.js";

/**
 * @param {{source: object, facts: {kind: string, ratio: number}, contract: string, day: string,
 *   observedAt: string, publication: string, informedAt?: string|null, title: string, detail: string,
 *   excerpt: object, sourceKind: string, sourceUrl: string, anticipatory?: 0|1}} input
 */
export function physicalSignal({
  source, facts, contract, day, observedAt, publication, informedAt = null, title, detail, excerpt,
  sourceKind, sourceUrl, anticipatory = 0
}) {
  const externalId = `${facts.kind}|${contract}|${day}`;
  const row = {
    external_id: externalId,
    row_key: externalId,
    ticker: contract,
    lens: "futures",
    kind: facts.kind,
    direction: "bullish",
    title,
    detail,
    strength: 1,
    informed_at: informedAt ?? day,
    observed_at: observedAt,
    publication_date: publication,
    anticipatory,
    source_kind: sourceKind,
    source_ref: `${contract} ${day}`,
    source_url: sourceUrl,
    excerpt: JSON.stringify(excerpt).slice(0, 400),
    provenance_quality: source.provenance_floor,
    crowding: AIX2.crowdingBase,
    price_at_disclosure: 0,
    price_usd: null,
    price_fallback: 0,
    ratio: facts.ratio,
    source: "live",
    ...sourceFields(source)
  };
  row.strength = deriveStrength(row).strength;
  return row;
}

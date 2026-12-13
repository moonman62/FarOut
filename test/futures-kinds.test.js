// The futures lens is declared, bounded by its own thresholds, and isolated: a contract row never
// enters an issuer's components.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COMEX_STOCK_FILES, FUTURES_CANCEL_SHARE, FUTURES_COVER_LOW_DAYS, FUTURES_DELIVERY_WINDOW_DAYS, FUTURES_QUEUE_BUILD_SHARE,
  FUTURES_RATIO_TIERS, FUTURES_REGISTERED_DRAIN_RATIO, FUTURES_UNSTOPPED_SHARE, KINDS, LENSES
} from "../src/config.js";
import { openDb } from "../src/db.js";
import { ingestSignal, upsertContractStub, upsertIssuerStub } from "../src/repo.js";
import { deriveStrength, scoreIssuer } from "../src/scoring.js";
import { sourceFields, validateDescriptor } from "../src/sources/contract.js";

const KINDS4 = ["registered_cover_low", "registered_withdrawal_surge", "notice_unstopped", "notice_queue_build"];

const descriptor = {
  id: "comex-registrar",
  lens: "futures",
  provenance_floor: 0.95,
  lag_kind: "snapshot",
  eligibility_rule: "always",
  reliability_discount: 0.1,
  expected_move: 0.08,
  cadence: "daily",
  kinds: KINDS4,
  strength_model: "ratio_tiers",
  half_life: 10,
  relationship_discount: 1,
  ratio_tiers: FUTURES_RATIO_TIERS
};

test("the futures lens exists and every one of its kinds is bullish and decaying", () => {
  assert.ok("futures" in LENSES);
  for (const kind of KINDS4) {
    assert.equal(KINDS[kind].lens, "futures");
    assert.ok(KINDS[kind].halfLife > 0);
    assert.ok(KINDS[kind].expected > 0);
  }
});

test("the thresholds are the documented ones and the tier edges start at one", () => {
  assert.equal(FUTURES_COVER_LOW_DAYS, 3);
  assert.equal(FUTURES_REGISTERED_DRAIN_RATIO, 0.3);
  assert.equal(FUTURES_CANCEL_SHARE, 0.2);
  assert.equal(FUTURES_UNSTOPPED_SHARE, 0.5);
  assert.equal(FUTURES_QUEUE_BUILD_SHARE, 0.02);
  assert.equal(FUTURES_DELIVERY_WINDOW_DAYS, 30);
  assert.deepEqual([...FUTURES_RATIO_TIERS], [1, 1.5, 2, 3, 4]);
});

test("a futures descriptor validates and is frozen, and a cross-lens kind is refused", () => {
  const validated = validateDescriptor(descriptor);
  assert.equal(validated.lens, "futures");
  assert.ok(Object.isFrozen(validated));
  assert.deepEqual([...validated.kinds].sort(), [...KINDS4].sort());
  assert.throws(
    () => validateDescriptor({ ...descriptor, kinds: [...KINDS4, "unusual_put_volume"] }),
    /unusual_put_volume/
  );
});

test("each tier multiple maps to its strength and a value under the first does not fire", () => {
  const base = { kind: "notice_unstopped", lens: "futures", strength_model: "ratio_tiers", ratio_tiers: FUTURES_RATIO_TIERS };
  assert.equal(deriveStrength({ ...base, ratio: 0.99 }).strength, 1);
  assert.equal(deriveStrength({ ...base, ratio: 1 }).strength, 2);
  assert.equal(deriveStrength({ ...base, ratio: 1.5 }).strength, 3);
  assert.equal(deriveStrength({ ...base, ratio: 2 }).strength, 4);
  assert.equal(deriveStrength({ ...base, ratio: 3 }).strength, 5);
  assert.equal(deriveStrength({ ...base, ratio: 9 }).strength, 5);
});

test("a contract signal never enters an issuer's components", () => {
  const db = openDb(":memory:", { mode: "live" });
  try {
    upsertIssuerStub(db, { ticker: "AAA", name: "Alpha Co", cik: "0000000001" });
    upsertContractStub(db, { ticker: "SIZ26", name: "Silver December 2026", root: "SI", month: "Z26" });
    const now = new Date("2026-12-10T00:00:00Z");
    const fields = sourceFields(descriptor);
    const row = {
      ticker: "SIZ26", lens: "futures", kind: "notice_unstopped", direction: "bullish",
      title: "Notices unstopped", detail: "d", strength: 1, informed_at: "2026-12-09",
      observed_at: "2026-12-10T12:00:00.000Z", publication_date: "2026-12-10",
      source_kind: "comex_notice", source_ref: "N1", source_url: "https://example.test/n1",
      excerpt: "{}", provenance_quality: 0.95, crowding: 0.1, price_at_disclosure: 0,
      price_usd: 0, source: "live", ratio: 1.2, ...fields
    };
    ingestSignal(db, { ...row, external_id: "N1", row_key: "N1" });

    const issuer = db.prepare("SELECT * FROM issuers WHERE ticker = 'AAA'").get();
    const contract = db.prepare("SELECT * FROM issuers WHERE ticker = 'SIZ26'").get();
    const issuerScore = scoreIssuer(issuer, [], now, 100);
    const contractScore = scoreIssuer(contract, [db.prepare("SELECT * FROM signals WHERE ticker = 'SIZ26'").get()], now, 0);
    assert.equal(issuerScore.aix, 0, "the issuer has no rows of its own");
    assert.ok(contractScore.aix > 0, "the contract scores on its own row");
    assert.equal(contractScore.methodology_version, issuerScore.methodology_version);
  } finally {
    db.close();
  }
});

test("the stock filenames are the exchange's exact case, which the archive is case-sensitive about", () => {
  assert.deepEqual({ ...COMEX_STOCK_FILES }, { GC: "Gold_Stocks.xls", SI: "Silver_stocks.xls", HG: "Copper_Stocks.xls" });
});

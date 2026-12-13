# 06: Corroboration book gate, alerts and cohorts

**What to build:** Positioning index-eligible alone, book-eligible only with same-direction corroboration or AIX ≥ 72; watchlist-only alerts at strength 4–5; cohorts only for priced signals.

**Blocked by:** 05

**Status:** resolved

- [x] A lone positioning signal is in AIX but not a book.
- [x] Same-direction second-lens evidence unlocks the book; AIX ≥ 72 does too.
- [x] Positioning alerts require watchlist, threshold kind and strength 4–5.
- [x] Priced positioning signals open cohorts; unpriced do not.
- [x] A rerun does not duplicate alert or cohort.

## Comments

The book gate already lived on the contract and the scorer (`corroborated_or_high`, asked after
index eligibility), so this ticket made the alert and cohort paths follow it.

`alertEligible` now takes the gate context: a positioning row must be a priced `ratio_tiers` row and
must clear the same book predicate with a same-direction second lens from the issuer's current rows
and the issuer's AIX. Form 4 and congressional rows keep their rules. The alert candidate query
selects `lens`, `eligibility_rule` and `publication_date`, scores the issuer once inside the store
transaction, and filters through that gate, so no positioning alert can land before it. FINRA and
OCC now report `alert_days`; OCC previously reported none. Alerts key on the publication day, not
the report session, and the `(ticker, day)` guard means a call-volume side and a bullish skew side
share one row; a rerun recounts rather than duplicates.

Cohorts stay separate: `ledgerEligible` asks price, identity and the index rule only, so a lone
priced positioning print opens its 5- and 20-day cohorts even when it holds no book slot; an
unpriced row opens none. `runLedgerDay` still asks the book gate separately through
`ledger.isEligible`.

The cold-start fixture supplies 10 sessions and the null-spot fixture 20, with a null spot so the
report is volume-only. Proven in `test/positioning-gate.test.js`; `test/options-signals.test.js`
remains the classifier suite.

# 08: Congressional alerts and ledger

**What to build:** Congressional signals alert only on watched issuers at strength 4–5 and committee fit, and enter ledger cohorts and books only when priced and fit.

**Blocked by:** 07

**Status:** ready-for-agent

- [x] A watched, fitting strength-4 trade alerts once per issuer per day.
- [x] A non-fit or unresolved trade does not alert.
- [x] A priced, fit signal opens 5- and 20-day cohorts.
- [x] Book eligibility requires fit, price and the AIX floor.
- [x] A rerun does not duplicate an alert or cohort.

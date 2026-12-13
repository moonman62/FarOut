# 10: Float proxy enrichment

**What to build:** The 0.5% float gate is dead on live data: issuer stubs carry `float_shares` 0 and nothing updates it. Fetch SEC `dei:EntityCommonStockSharesOutstanding` per active CIK as a documented float proxy, cache it with a fetched date, refresh monthly by command, and use it for the short-interest gate.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] `pnpm floats` fills `issuer.float_shares` from the SEC company concept, paced, resumable, cached with a date.
- [ ] A missing or malformed concept leaves the gate named-unknown, never zero.
- [ ] The short-interest gate uses the proxy and names it as a proxy.
- [ ] A refresh older than 30 days is retried.
- [ ] Stub upsert stops preserving a zero float when a real value exists.

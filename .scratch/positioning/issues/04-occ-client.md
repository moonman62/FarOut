# 04: OCC client and spot

**What to build:** Per-symbol OCC put/call volume and contract open interest after the close at 1 req/s, cached raw JSON, with spot from the price cache. Fail typed on a missing or thin symbol.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Volume and series open interest are fetched for universe symbols after the close.
- [ ] Raw JSON is cached by symbol and day; a rerun reuses it.
- [ ] Spot comes from the existing bar cache and missing spot degrades to volume-only.
- [ ] A 404 or malformed body is typed and the pass continues.
- [ ] A read-only `occ:probe` validates one symbol.

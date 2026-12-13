# 02: FINRA client and cycle discovery

**What to build:** The FINRA consolidated short-interest source: official settlement calendar, publication-day cursor, async POST plus S3 result download, raw CSV hash, and fail-closed malformed or empty cycles.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Discovery derives the official publication date and pulls once per cycle.
- [ ] An async 202 result is followed to its signed result file.
- [ ] Raw CSV is hashed and retained; a rerun does not refetch the cycle.
- [ ] Empty or malformed cycle fails without advancing the cursor.
- [ ] A read-only `finra:probe` validates the endpoint on demand.

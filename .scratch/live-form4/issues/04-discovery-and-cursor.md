# 04: Submissions discovery and cursor

**What to build:** The nightly discovery stage: per-issuer submissions lookup, per-issuer cursor, seven-day catch-up after downtime, idempotent storage, dry run and cheap holiday exit. A fetched filing becomes a live signal end to end through the ingest command.

**Blocked by:** 02, 03

**Status:** ready-for-agent

- [ ] Ingest polls the transport only for universe CIKs, filtered to forms 4 and 4/A with acceptance past the cursor.
- [ ] Every fetched accession is stored once; rerunning the same window creates no duplicates.
- [ ] A cursor advances only after a filing is stored or rejected, and a seven-day gap is caught up.
- [ ] Weekend and holiday runs exit without transport calls and say so.
- [ ] Dry run lists what would be fetched and stored without writing.
- [ ] The ingest status payload exposes last run, last success, counts and current errors.
- [ ] A synthetic new filing appears as a sourced live signal in the desk after one ingest run.

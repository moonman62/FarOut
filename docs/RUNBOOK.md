# Operator runbook — nightly ingest

The unattended path is a Windows scheduled task at 23:30 New York on weekdays. It runs one polite
EDGAR discovery pass over the active universe plus the watchlist, then the paced price stage and the
paper ledger, and writes a rotating log. Everything below is local; there is no server to page.

Read this before registering the task, and again after any failed night.

## 1. What a night does

1. `scripts/nightly-ingest.ps1` wakes at the task trigger, works out 23:30 `America/New_York` on
   this machine (so time zone and daylight saving do not matter), waits if it is early, and then
   runs `src/ingest.js` hidden with `--quiet --log-file`.
2. The ingest refuses before any network call while the contact is unset.
3. On a weekend or exchange holiday it records `skipped` and exits; holidays are checked in New York
   time, not local time.
4. Otherwise it polls submissions per active issuer, fetches only new accessions, stores signals or
   typed rejections, then prices the day and builds the ledger.
5. The run is recorded in `ingest_runs`; the health strip and `GET /api/v1/ingest/status` read it.

Wall time is dominated by politeness, not work: roughly one second per issuer and one second per
priced symbol (universe plus benchmarks), plus three paced requests per name for the OCC options
stage, plus the bar fill for a symbol with no cached close, so a ~500-name universe is around an
hour. The task limit is 27 hours, which leaves room for a wrapper that waits for 23:30 ET from a
distant time zone. A dry run proves discovery only: it fetches no XML, skips prices and skips the
ledger.

## 2. Go-live checklist

1. `pnpm test` and `pnpm smoke` pass on the deployed commit.
2. Set the one contact setting EDGAR requires: `pnpm contact --email="you@example.com"`.
   `pnpm contact` must echo the address and the exact `User-Agent`.
3. Resolve the universe first: `pnpm universe:dry`, inspect unmatched names, then `pnpm universe`.
4. Prove discovery without network writes: `pnpm ingest:dry`. Then run one real `pnpm ingest` by
   hand and read the summary. A first run on a fresh live database may legitimately find nothing.
5. Warm the price cache for the day: `pnpm prices --day <today>`, then `pnpm ledger` once to confirm
   the ledger materialises.
6. Seed the float proxy once so the short-interest gate has a denominator: `pnpm floats`. It is paced,
   cached for 30 days and resumes from the stale list; rerun it monthly. A name whose concept is
   missing or malformed stays named-unknown rather than zero.
7. Run `pnpm doctor`: it must pass on aliases populated, no undated positioning signals, and at least 80% float coverage.
8. Register the task: `pnpm schedule`. Confirm the definition with `pnpm schedule:show` and check
   Task Scheduler shows the trigger at 23:30 with the hidden PowerShell action.
9. Watch the first night's log (`Get-Content data/logs/ingest.log -Tail 40`) and the desk's health
   strip. The wrapper's plan can be checked with
   `powershell -NoProfile -File scripts/nightly-ingest.ps1 -Plan`.
10. Leave a contact that a person actually reads: EDGAR's only way to reach you is that header.

The task runs only while you are logged on, because it uses the local database. Keep the machine
awake across the run; `StartWhenAvailable` heals a missed trigger at the next boot or logon, and the
seven-day cursor floor then catches up the filings.

## 3. Daily check (under a minute)

- Health strip in the desk rail: last run status, rejects, last success, the failing source, or a throttle line.
- `GET /api/v1/ingest/status` with the local key: `last_run`, `last_success`, `errors`, counts and `sources[]`. Read `sources[]` first: each source carries its own health, so an EDGAR failure is not confused with a House one.
- Tail the log for `ERROR` and for the run summary.
- Filings page, `state=rejected`: every rejection is one line with a reason.
- `pnpm ledger --json` when a verdict is near; the sheet is the mechanical read.

A night with no new filings is normal. A night with no run row at all is not: check Task Scheduler.

## 4. Status meanings

| Status | Meaning | Action |
|---|---|---|
| `ok` | Discovery, prices and ledger finished | None |
| `partial` | At least one stage failed or a row is unpriced, but the run finished | Read §7 and §8; fix before the next night |
| `failed` | Discovery could not finish, or every issuer failed | Read §5 or §9; the run resumes from the cursors |
| `skipped` | Market closed, empty universe, another run active, or throttle cooldown | Check `skipped_reason`; a cooldown skip is expected and cheap |
| `running` | A run is in flight | Wait; older than an hour is `stale_running` and no longer blocks |

`partial` is a bad night, not a warning to sit on. A partial run has already stored what it fetched;
the remaining issuers keep their cursors and heal on the next run. Find the failing issuer in
`errors` or the inbox and fix the cause (usually a throttle or a malformed document) before it
repeats. Read the per-source health in `sources[]` and the desk strip: a `failed` source is out while
the other stages keep running, so fix only that source and let the next night catch up the rest.

## 5. Throttle recovery (403/429)

EDGAR throttles by IP, not by key. The transport already paces at 1 request/second and retries 403
and 429 three times with exponential backoff. A persistent answer stops the pass, records the run as
`failed`, and arms a 15-minute cooldown. The SEC says access resumes after the rate stays under the
limit for ten minutes, so fifteen is a safe floor.

1. Do not loop the run. Repeated retries extend the block.
2. Confirm the contact is set and well-formed: `pnpm contact`.
3. Check that nothing else on this IP (another checkout, a browser scraper, `pnpm prices`) is
   hammering EDGAR. Wait at least ten minutes with no SEC traffic.
4. Resume from the exact cursor position: `pnpm ingest:resume`. It clears the cooldown and runs
   now; the weekend and holiday cheap exits still apply.
5. If it throttles again, wait longer (30–60 minutes), then resume once more. If 403 persists with a
   correct contact, EDGAR may have blocked the IP: try another network, then re-read the SEC fair
   access page.
6. A missed night is not lost while it is inside seven days: the next run's cursor floor catches up.
   Past seven days, the backfill is the recovery path.

The health strip shows `EDGAR throttle · resume by <time>` until the cooldown expires or
`pnpm ingest:resume` clears it. A scheduled night inside the cooldown exits `skipped` without a
network call.

### House source outage

The House stage is independent of EDGAR. An empty, truncated or malformed disclosure index, or one
failed document, marks `house-ptr` `failed` in `sources[]` and leaves `sec-form4` and its cursors
alone; the run is `partial` while EDGAR remains healthy, and `failed` only when every source failed.
House cursors are per year and DocID class and never move past an unfetched candidate, so a missed
day heals from the same index on the next run.

1. Confirm the failing source in the strip or `sources[]`. A House failure beside `sec-form4: ok` is
   not an EDGAR throttle: do not run `pnpm ingest:resume` for it.
2. Fetch the index by hand (`financial-pdfs/{YYYY}FD.zip`) and check for a truncated archive or a
   missing XML entry. The Clerk rebuilds the index around 09:00 ET; a morning run can see a partial
   build.
3. A single rejected PDF is inbox evidence, not a source outage: retry it with
   `pnpm filings:retry <DocID>` after reading the reason. `needs_ocr` is terminal in this chapter.
4. Run `pnpm ingest:dry` to prove House discovery lists candidates again before the next real night.
   A dry run makes the index request only and fetches no PDF.
5. A bad index day loses nothing while it stays inside the DocID cursor: the next good index offers
   the same rows. If the failure lasts past the retention window for the raw files, the calibration
   backfill is the fallback: it re-walks the House index by year and page, prices each document from
   explicit history chunks before its store, and marks every row `calibration = 1`. The run creates
   no ledger cohort or pick, and the nightly pass will not later re-price those rows, so treat a
   missing backfill bar as a pending expectation that only a backfill retry clears.

### FINRA short-interest outage

The positioning stages are independent of the filing sources. A failed async job, a 204 on a derived
cycle or an empty/malformed result fails only `finra-short`; the cursor stays on the last settlement
taken, so the next run retries the same cycle rather than skipping it.

1. Confirm the failing source in the strip or `sources[]`. Do not run `pnpm ingest:resume` for it.
2. Run `pnpm finra:probe` once by hand. It is read-only: no database and no raw file. It derives the
   latest official cycle and prints the result hash; pin a cycle with
   `pnpm finra:probe --settlement=YYYY-MM-DD --limit=5` when the probe itself looks wrong.
3. A 204 is normal before the official seventh-business-day publication; check the derived date in
   the probe line before treating it as an outage.
4. An empty or malformed cycle leaves the cursor alone by design. Re-run `pnpm ingest` after the host
   recovers; the probe proves the same cycle is readable first.
5. A missed publication catches up in order on the next run while it stays inside the seven-day
   window. The twelve-month backfill is calibration-only and is not a recovery path for the forward
   ledger.

### OCC source outage

The OCC stage is independent of both filing sources. A `404` or a malformed body is one typed symbol
rejection with its inbox reason, not a stage failure; a transport that keeps failing, or every symbol
failing, marks `occ-options` `failed` in `sources[]` and leaves `sec-form4` and `house-ptr` alone.

1. Confirm the failing source in the strip or `sources[]`. An OCC failure beside a healthy filing
   source is not an EDGAR throttle: do not run `pnpm ingest:resume` for it.
2. Run `pnpm occ:probe` (or `pnpm occ:probe <SYMBOL>`) once by hand. It is read-only and keeps the
   live cache cold (`cacheDir: null`). A typed `not_found` or `thin_symbol` for a single name is
   normal; a run of transport failures points at the host.
3. The report day is always the prior completed session, so the nightly never depends on today's
   publication landing. A missed night is recovered on the next run of that same day, or by running
   `pnpm ingest` again; the raw JSON cache makes that rerun free for the symbols it already fetched.
4. A missing spot bar is not a failure: the observation stores volume only and ticket 05 sees no
   spot. Repair the bar with `pnpm prices --day <report-date>` if a later read needs it.
5. The raw cache lives under `data/occ-cache/<report-date>/`; deleting one file forces that symbol
   to be fetched again without touching the stored observation.

### COMEX physical source outage

The two futures sources read CME's own delivery reports. CME blocks whole egress IPs with a 403 and a
JSON apology — including `robots.txt` — so the transport tries the live host and falls back to the
Wayback copy, refusing a snapshot older than four days rather than storing it as today's metal.

1. Confirm the failing source in the strip or `sources[]`. A block is a `503` on the document, so it
   fails only that source and holds its cursor; a `404` is a real absence for that day.
2. Run `pnpm comex:probe` once by hand. It is read-only, writes nothing, and prints which route
   answered (`cme` or `archive`). Everything on `archive` means the egress IP is blocked.
3. A stale-snapshot refusal reads `no archive snapshot ... newer than 4 days`. Nothing to repair: the
   next run retries. Do not hand-copy an old workbook in as current.
4. Everything on `cme` after being blocked means the block lifted. No action either way.
5. The report day is always a completed session; a missed night is caught up in order on the next run
   within the ten-day cap.

### CFTC cohort source

The cohort lens reads the CFTC archive. It is weekly, as of Tuesday and published Friday, so a quiet
week is normal and an empty one is not an outage.

1. Confirm the failing source in the strip or `sources[]`. A rejected archive holds the cursor; a 404 is
a year with no archive.
2. Run `pnpm cot:probe`. It reads the archive, prints the per market lines and writes nothing.
3. Under a hundred stored weeks nothing fires by design and the inbox note says how many legs were held.
Fill the floor once with `pnpm cot:backfill` (add `--force` to replay an already-stored year and
regenerate its signals).
4. The doctor warns when open interest is more than ten days old; that is two missed Fridays, not one.

## 6. Parser failures and the reject path

A rejection is not a crash: the accession stays in the inbox with a stable reason and the run
continues. Rejection codes are documented in `docs/DATA.md` (`malformed_xml`, `not_form4`,
`missing_symbol`, `missing_owners`, `unknown_code`, `no_supported_rows`, `absent_xml`, and the rest).

1. Open the Filings page with `state=rejected`; read the reason and the document URL.
2. `malformed_xml` / `missing_issuer` on a real filing: open the primary document. A truncated
   document is EDGAR noise and can be retried; a schema shape we do not parse is a parser bug.
3. `no_supported_rows`: the filing carries only codes we exclude (`A`, `M`, `F`, `G`, …). Expected;
   leave it. An unknown code beside an accepted row is a warning, not a rejection.
4. After a parser fix or a transient document problem, re-open the row:
   `pnpm filings:retry <accession>`. It rewinds the issuer cursor and marks the row for refetch.
5. `pnpm ingest:dry` to confirm the accession is offered again, then `pnpm ingest`.
6. The retry path is bounded by the seven-day window. An older rejection needs the backfill.

Never edit or delete a signal row to force a reparse: the row key makes re-ingest idempotent, and
the inbox is the audit trail of what was tried.

### Scanned disclosures (OCR)

A PTR with no text layer stores as `needs_ocr` and stops. `pnpm ocr [--limit N]` refetches the oldest
of them and reads them locally with `tesseract`; two attempts is the budget and `--force` resets it.

1. Install both tools once per machine: `winget install UB-Mannheim.TesseractOCR oschwartz10612.Poppler`.
   Without them the command names what is missing and nothing else changes.
2. `pnpm ocr --dry-run` lists what would be read. Keep `--limit` low the first time; local OCR on a
   degraded scan is slow and not always right.
3. An OCR that finds no row returns `ocr_no_rows` with the page confidence. At two attempts the
   document is for a human to read; the inbox keeps the reason and the document URL.
4. An OCR-parsed row is second-hand text. Treat a low confidence page as a lead, not as a print.

### Unresolved filers

An unmatched or ambiguous House filer appears in the Filings page identity queue and in
`GET /api/v1/filings/queue`, with `unmatched`, `ambiguous` or `missing_filer` as its reason. Its
rows are stored and visible but held out of AIX. Confirm the printed name and state/district in the
PDF, then promote it with `pnpm resolve --actor=<unresolved id> --bioguide=<official id>` or the
queue's Resolve control. Every queued signal moves to the member actor, the queue rows close, and
the filer key is remembered so later filings resolve without another review. Refresh a stale
official list with `pnpm members:refresh`.

## 7. Unpriced data

An unpriced day means no usable close was stored for a ticker and date. It is recorded in
`price_unpriced_days` with a reason and shown as `unpriced` in `GET /api/v1/meta`; the ledger writes
the row `unpriced` and waits rather than filling at the previous close.

1. Check `pnpm prices --day <date>` for the reason per ticker (`not_found`, `absent_bar`,
   `http_429`, `fetch_failed`).
2. One name only, `not_found`: usually a real delisting or ticker change. Run `pnpm universe:dry`;
   a vanished name is marked delisted and stops being priced.
3. A venue-wide `fetch_failed`/`http_429`: the Yahoo transport is down or throttling. Wait, then
   `pnpm prices --day <date> --force`. The next ingest's price stage retries only missing rows.
4. Once the bar is cached, a later same-day ledger run settles the pending entry or exit. A fill
   that was already marked `unpriced` is never rewritten; it stays out of metrics.
5. A calibration row is the exception: the nightly pass skips it, so caching the bar later does not
   price it. Retry that history with `pnpm backfill` (the same page resumes); a shared ticker/day
   expectation clears only when no unpriced signal on that day remains.
6. Do not hand-insert closes. If a bar is wrong, rerun the price command with `--force` for that
   ticker and rebuild only a not-yet-materialised day.

## 8. Partial nights

`partial` means the run finished but something failed: one issuer, a price leg, or the ledger stage.
The summary and `errors` name it. Order of work:

1. Read the error. A single issuer is usually a transient EDGAR 5xx; the cursor stayed put and the
   next night retries it.
2. If the failing stage is the ledger, the ingest itself was fine. Fix the reported cause, then run
   the same day again (`pnpm ingest`); a snapshot is materialised once, so the rerun only fills,
   closes and appends corrections.
3. Check the health strip's reject count and the inbox before leaving it. Two partial nights in a
   row is a pattern, not noise.
4. Record what you changed in the commit or desk notes; the verdict depends on knowing whether the
   data or the rules moved.

## 9. Reading the success verdict

The verdict is mechanical and pre-registered in ADR-0006; do not tune it to the run.

`pnpm ledger` prints the honest read: sessions recorded, cohorts closed, mean and median 5-day
excess, hit rate, IC with its pair count, drawdown with its sample, each threshold as PASS/fail, and
the verdict. `pnpm ledger --json` is the agent form.

| Check | Threshold |
|---|---|
| Closed 5-day cohorts | ≥ 150 |
| Mean 5-day excess after costs | > 0 |
| Hit rate | ≥ 52% |
| Information coefficient | ≥ 0.05 |
| Long book mean excess | > 0 |

Read at 60 recorded sessions. Under 60 it says `not_due` and shows `due_in`; the kill clock shows
`kill_in` and turns `kill` at 120 sessions without a positive read. A missing IC is a fail, never a
zero. Thin samples are labelled by their `n`: an early pass is not a result.

Two rules of hygiene: the read only counts rows under the current `ledger_rules_version`, and a
rules change restarts the count. Never compare a read across versions.

## 10. Logs

- Live log: `data/logs/ingest.log`. Rotated at 5 MB, five archives (`.1` newest … `.5`), so a bad
  month cannot fill the disk.
- Each line starts with an ISO-8601 UTC stamp; wrapper lines are prefixed `nightly:` and captured
  errors `ERROR`.
- Look at the tail first: `Get-Content data/logs/ingest.log -Tail 60`.
- Find failures: `Select-String -Path data/logs/ingest.log -Pattern 'ERROR|throttle|failed'`.
- The database keeps the durable record (`ingest_runs`, `filings_inbox`); the log is for narrating
  the night. Deleting logs is safe once the run rows look right.

The task writes the log even when it refuses for a missing contact.

## 11. Stopping and disabling

Stop the run that is in flight, without touching the schedule:

```powershell
Stop-ScheduledTask -TaskName "FarOut nightly ingest" -TaskPath "\FarOut\"
schtasks /End /TN "\FarOut\FarOut nightly ingest"
```

Pause future nights, keeping the definition:

```powershell
Disable-ScheduledTask -TaskName "FarOut nightly ingest" -TaskPath "\FarOut\"
```

Re-enable it:

```powershell
Enable-ScheduledTask -TaskName "FarOut nightly ingest" -TaskPath "\FarOut\"
```

Remove it completely: `pnpm schedule:unregister`, or delete the `FarOut` folder in Task Scheduler.
A stopped or disabled task does not advance cursors; missing nights are caught up within seven days
on the next run. To run one night by hand without the task: `pnpm ingest`.

## 12. Command reference

| Command | Use |
|---|---|
| `pnpm contact --email=...` | Set the one EDGAR identity |
| `pnpm universe:dry` / `pnpm universe` | Validate then resolve the committed universe and watchlist |
| `pnpm ingest:dry` | Discovery-only dry run; writes a run row and nothing else |
| `pnpm ingest` | One real pass, the manual fallback |
| `pnpm ingest:resume` | Clear a throttle cooldown and resume from the cursors |
| `pnpm prices --day YYYY-MM-DD [--force]` | Repair or warm the price cache |
| `pnpm ledger [--json]` | Read the verdict; read-only |
| `pnpm filings:retry <accession>` | Re-open one rejected filing |
| `pnpm members:refresh` | Refresh the official member list and committees now |
| `pnpm finra:probe [--settlement=YYYY-MM-DD] [--limit=N]` | Read-only FINRA cycle fetch + hash |
| `pnpm occ:probe [SYMBOL]` | Read-only OCC volume + series check for one symbol |
| `pnpm resolve --actor=<id> --bioguide=<id>` | Promote one queued unresolved filer onto the official member |
| `pnpm schedule` / `pnpm schedule:show` / `pnpm schedule:unregister` | Manage the task |
| `pnpm nightly` | Run the wrapper once, no wait (still exits on a closed market) |

## 13. Known limits

- The scheduled task is per user and per machine; there is no server and no cross-machine lock.
  Running a manual ingest on another checkout against the same live database can collide; the
  single-flight guard handles the same database, not two databases.
- EDGAR's nightly index build is the reason for 23:30 ET. A run much earlier can miss late
  acceptances; the next night's catch-up finds them.
- The House index rebuilds around 09:00 ET; a run before that sees the previous build, and a partial
  build fails the House stage closed rather than trimming candidates.
- The ledger is a paper record, not an execution record: no slippage, borrow or capacity.
- Yahoo has no SLA. An outage shows up as unpriced days, never as stale fills.
- Raw XML is retained 90 days; the provenance URL, signal, bars and ledger persist.


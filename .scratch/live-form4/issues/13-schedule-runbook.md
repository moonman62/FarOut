# 13: Nightly schedule and operator runbook

**What to build:** The unattended path: a Windows scheduled task at 23:30 ET, the contact User-Agent setting, catch-up after downtime, a manual recovery command and a runbook covering failed runs, throttling, unpriced days and the success read.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] A scheduled task runs the ingest nightly at 23:30 ET without a console window.
- [ ] The contact User-Agent is configured in one place and refuses to run ingest while unset.
- [ ] A missed night is caught up on the next run within seven days.
- [ ] A 403/429 backs off and is reported, with a command to resume after recovery.
- [ ] The runbook covers throttle recovery, failed parser cases, unpriced data and reading the success verdict.
- [ ] The task logs to a rotating file and the health strip reflects the last run.
- [ ] Stopping or disabling the task is documented.

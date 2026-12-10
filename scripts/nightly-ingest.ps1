# Nightly ingest wrapper for the Windows scheduled task.
#
# The task wakes this script; the script aligns itself to 23:30 America/New_York, so the schedule
# stays correct from any machine time zone and across daylight saving. It then runs the ingest
# windowless with --quiet into a rotating log. A trigger that fires late (or a missed trigger that
# Task Scheduler starts on the next boot) runs immediately instead of waiting for the next night.
#
#   powershell -NoProfile -File scripts/nightly-ingest.ps1          normal nightly run
#   powershell -NoProfile -File scripts/nightly-ingest.ps1 -Now     run now, no wait
#   powershell -NoProfile -File scripts/nightly-ingest.ps1 -Plan    print the decision as JSON
#   ... -DryRun                                                      forward --dry-run to the ingest
#
# Weekends run immediately: the ingest exits cheaply on a closed market.

param(
  [switch]$Plan,
  [switch]$Now,
  [switch]$DryRun,
  [string]$LogPath
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

function Get-EasternZone {
  foreach ($id in @("Eastern Standard Time", "America/New_York")) {
    try { return [TimeZoneInfo]::FindSystemTimeZoneById($id) } catch { continue }
  }
  throw "No Eastern time zone is available on this machine."
}

$zone = Get-EasternZone
$utcNow = [DateTime]::UtcNow
$etNow = [TimeZoneInfo]::ConvertTimeFromUtc($utcNow, $zone)
$target = [DateTime]::SpecifyKind($etNow.Date.AddHours(23).AddMinutes(30), [DateTimeKind]::Unspecified)

$weekend = $etNow.DayOfWeek -eq [DayOfWeek]::Saturday -or $etNow.DayOfWeek -eq [DayOfWeek]::Sunday
$atOrAfter = $etNow.TimeOfDay -ge $target.TimeOfDay
$runNow = $Now -or $weekend -or $atOrAfter

$runAt = if ($runNow) { $etNow } else { $target }
$waitSeconds = [int][Math]::Max(0, [Math]::Ceiling(($runAt - $etNow).TotalSeconds))
$waiting = $waitSeconds -gt 0

if (-not $LogPath) { $LogPath = Join-Path $root "data/logs/ingest.log" }
$logDir = Split-Path -Parent $LogPath
$contactFile = if ($env:FAROUT_CONTACT_FILE) { $env:FAROUT_CONTACT_FILE } else { Join-Path $root "data/contact.txt" }

$arguments = @("--disable-warning=ExperimentalWarning", "src/ingest.js", "--log-file=$LogPath", "--quiet")
if ($DryRun) { $arguments += "--dry-run" }
$command = (@("node") + $arguments) -join " "

if ($Plan) {
  [ordered]@{
    ok           = $true
    et_now       = $etNow.ToString("yyyy-MM-ddTHH:mm:ss")
    weekend      = [bool]$weekend
    run_now      = [bool]$runNow
    run_at_et    = $runAt.ToString("yyyy-MM-ddTHH:mm:ss")
    wait_seconds = $waitSeconds
    waiting      = [bool]$waiting
    log          = $LogPath
    contact_file = $contactFile
    command      = $command
    dry_run      = [bool]$DryRun
  } | ConvertTo-Json -Compress
  exit 0
}

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Write-Nightly([string]$line) {
  $stamp = [DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
  Add-Content -LiteralPath $LogPath -Value "$stamp nightly: $line"
}

$contactSet = $false
if (Test-Path -LiteralPath $contactFile) {
  $contactSet = (Get-Content -LiteralPath $contactFile -Raw).Trim() -match "^[^@\s<>`"]{1,120}@[^@\s<>`"]+\.[^@\s<>`"]+$"
}
if (-not $contactSet) {
  Write-Nightly "SEC contact is not set in $contactFile; refusing before any call. Fix: pnpm contact --email=`"you@example.com`""
  exit 2
}

Write-Nightly ("start (et " + $etNow.ToString("yyyy-MM-dd HH:mm") + ", waiting " + $waitSeconds + "s)")
if ($waiting) { Start-Sleep -Seconds $waitSeconds }

Push-Location $root
try {
  $env:FAROUT_MODE = "live"
  & node @arguments
  $code = $LASTEXITCODE
  Write-Nightly "end (exit $code)"
  exit $code
} catch {
  Write-Nightly "wrapper error: $($_.Exception.Message)"
  exit 1
} finally {
  Pop-Location
}
